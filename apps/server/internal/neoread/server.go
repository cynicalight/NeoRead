package neoread

import (
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"neoread.local/server/internal/runtimeenv"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/net/http/httpguts"
	"golang.org/x/sync/semaphore"
	"golang.org/x/sync/singleflight"

	"neoread.local/server/internal/diagnostics"
	"neoread.local/server/internal/scholar"
)

type Server struct {
	startupSettings        json.RawMessage
	processingReady        <-chan struct{}
	chatReservations       map[string]bool
	chatMu                 sync.Mutex
	workGrants             workGrants
	chatRuns               map[string]*chatRun
	Diagnostics            *diagnostics.Store
	connectorMu            sync.Mutex
	connectorAvailable     bool
	connectorReason        string
	connectorRevision      atomic.Int64
	cite                   citeBroker
	zoteroMu               sync.Mutex
	zoteroScans            map[string]*zoteroScan
	endnoteScans           map[string]*endnoteScan
	annotationCheckLocks   sync.Map
	annotationMu           sync.Mutex
	annotationRevisions    map[string]string
	annotationSubscribers  map[string]map[chan struct{}]struct{}
	annotationHistory      []annotationChange
	corpusGate             *semaphore.Weighted
	overviewMu             sync.Mutex
	overviewActive         map[string]context.CancelFunc
	Store                  *Store
	Token                  string
	Web                    string
	aiMu                   sync.Mutex
	documentMu             sync.Mutex
	documentClosed         bool
	documentTasks          map[string]map[*documentTask]struct{}
	deletingDocuments      map[string]bool
	importMu               sync.Mutex
	configMu               sync.Mutex
	piLogins               sync.Map
	piWorker               piResidentWorker
	workWorkers            piWorkWorkers
	workbenchAutomation    workbenchAutomationRuntime
	translationMu          sync.Mutex
	translationSubscribers map[string]map[chan translationEvent]struct{}
	translationPreviews    map[translationPreviewKey]*TranslationBlock
	// conversionMu guards conversionRuns, the image conversions in flight.
	conversionMu   sync.Mutex
	conversionRuns map[string]map[*conversionRun]struct{}
	processingMu   sync.Mutex
	// processingWakes counts wakeProcessing runs, so work that hit a provider
	// rejection can tell whether the user changed a connection meanwhile.
	processingWakes     atomic.Uint64
	bookLayout          bookLayoutState
	gpuAbsenceLogged    atomic.Bool
	ocrDownload         ocrDownload
	ocrProbes           ocrProbes
	processingControlMu sync.Mutex
	activeProcessing    map[string]*documentTask
	blockedProcessing   map[string]bool
	modelMu             sync.Mutex
	modelCache          map[string]modelCatalogEntry
	modelLoads          map[string]*modelCatalogLoad
	paperRefresh        paperRefreshState
	paperTitleBackfill  atomic.Bool
	scholarMu           sync.Mutex
	scholar             *scholar.Client
	journalRankMu       sync.Mutex
	journalRankLast     time.Time
	journalRankRequests singleflight.Group
	capabilityRecheckMu sync.Mutex
	capabilityRechecks  map[string]capabilityRecheck
}

func NewServer(s *Store, token, web string) *Server {
	return &Server{Store: s, Token: token, Web: web, corpusGate: semaphore.NewWeighted(1)}
}
func id() string { b := make([]byte, 16); _, _ = rand.Read(b); return hex.EncodeToString(b) }
func respond(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

const documentBatchSize = 1024

// Encode one JSON array without retaining an encoded copy of the whole library.
// Store.Documents has already released SQLite before any potentially slow writes.
func writeCompressedDocuments(w io.Writer, docs []Document) error {
	z, _ := gzip.NewWriterLevel(w, gzip.BestSpeed)
	for start := 0; start < len(docs); start += documentBatchSize {
		b, err := json.Marshal(docs[start:min(start+documentBatchSize, len(docs))])
		if err != nil {
			return err
		}
		// Keep the first opening bracket and replace later ones with separators.
		if start > 0 {
			b[0] = ','
		}
		if _, err := z.Write(b[:len(b)-1]); err != nil {
			return err
		}
	}
	if _, err := z.Write([]byte("]\n")); err != nil {
		return err
	}
	return z.Close()
}

func fail(w http.ResponseWriter, status int, message string) {
	failWithCode(w, status, message, "")
}
func failWithCode(w http.ResponseWriter, status int, message, code string) {
	if out, ok := w.(*diagnosticResponse); ok {
		// UI explanations can contain private titles or bare hostnames.
		out.server.diagnosticEvent(slog.LevelError, "http.failure", "requestId", out.requestID, "status", status, "errorCode", fmt.Sprintf("http_%d", status))
	}
	body := map[string]string{"error": message}
	if code != "" {
		body["code"] = code
	}
	respond(w, status, body)
}
func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil {
		fail(w, 400, "无效的请求内容")
		return false
	}
	return true
}
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	if runtimeenv.Default.Enabled() {
		mux.HandleFunc("POST /api/desktop-runtime/{stage}", func(w http.ResponseWriter, r *http.Request) {
			var values map[string]*string
			if !decode(w, r, &values) {
				return
			}
			stage := r.PathValue("stage")
			if err := runtimeenv.Default.Apply(stage, values); err != nil {
				fail(w, 400, "无效或重复的启动环境配置")
				return
			}
			s.diagnosticEvent(slog.LevelInfo, "startup.runtime_ready", "phase", stage)
			respond(w, 200, map[string]bool{"ready": true})
		})
	}
	mux.HandleFunc("POST /api/diagnostics/events", s.recordDiagnostic)
	mux.HandleFunc("GET /api/diagnostics/export", s.exportDiagnostics)
	mux.HandleFunc("GET /api/diagnostics/paper-refresh", s.paperRefreshStatus)
	mux.HandleFunc("POST /api/diagnostics/paper-refresh", s.startPaperRefresh)
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) { respond(w, 200, map[string]string{"status": "ok"}) })
	mux.HandleFunc("GET /api/documents", func(w http.ResponseWriter, r *http.Request) {
		v, e := s.Store.Documents()
		if e != nil {
			s.diagnosticEvent(slog.LevelError, "database.read_failed", "requestId", requestID(r.Context()), "cause", e.Error())
			fail(w, 500, "无法读取书库")
			return
		}
		w.Header().Add("Vary", "Accept-Encoding")
		// Keep small loopback responses cheap. Only opt in for an explicit,
		// unweighted gzip token, as sent by browsers and Go's HTTP client.
		if len(v) >= documentBatchSize && httpguts.HeaderValuesContainsToken(r.Header.Values("Accept-Encoding"), "gzip") {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Content-Encoding", "gzip")
			if err := writeCompressedDocuments(w, v); err != nil {
				s.diagnosticEvent(slog.LevelError, "http.failure", "requestId", requestID(r.Context()), "errorCode", "document_list_write")
			}
			return
		}
		respond(w, 200, v)
	})
	mux.HandleFunc("GET /api/tag-boards", s.tagBoards)
	mux.HandleFunc("POST /api/tag-boards", s.saveTagBoard)
	mux.HandleFunc("PUT /api/tag-boards/{id}", s.saveTagBoard)
	mux.HandleFunc("DELETE /api/tag-boards/{id}", s.deleteTagBoard)
	mux.HandleFunc("GET /api/import/zotero", s.zoteroDefaults)
	mux.HandleFunc("GET /api/connector/status", s.connectorStatus)
	mux.HandleFunc("GET /api/journal-ranks/config", s.getJournalRankConfig)
	mux.HandleFunc("PUT /api/journal-ranks/config", s.putJournalRankConfig)
	mux.HandleFunc("GET /api/documents/{id}/journal-rank", s.documentJournalRank)
	mux.HandleFunc("GET /api/connector/revision", s.connectorRevisionStatus)
	mux.HandleFunc("GET /api/cite/events", s.citeEvents)
	mux.HandleFunc("POST /api/cite/transactions/{id}/call", s.citeCall)
	mux.HandleFunc("POST /api/cite/transactions/{id}/complete", s.citeComplete)
	mux.HandleFunc("GET /api/documents/{id}/snapshot", s.connectorSnapshotStatus)
	mux.HandleFunc("POST /api/import/zotero/scan", s.scanZotero)
	mux.HandleFunc("POST /api/import/endnote/scan", s.scanEndNote)
	mux.HandleFunc("POST /api/import/endnote", s.importEndNote)
	mux.HandleFunc("POST /api/import/zotero", s.importZotero)
	mux.HandleFunc("POST /api/documents", s.importDocument)
	mux.HandleFunc("POST /api/documents/{id}/reparse", s.reparseDocument)
	mux.HandleFunc("POST /api/documents/resolve", s.resolveDocument)
	mux.HandleFunc("GET /api/documents/{id}/navigation", s.documentNavigation)
	mux.HandleFunc("PUT /api/documents/{id}/navigation", s.saveDocumentNavigation)
	mux.HandleFunc("GET /api/documents/{id}/note", s.documentNote)
	mux.HandleFunc("GET /api/documents/{id}/attachments", s.listPaperAttachments)
	mux.HandleFunc("POST /api/documents/{id}/attachments", s.addPaperAttachment)
	mux.HandleFunc("PATCH /api/documents/{id}/attachments/{attachment}", s.updatePaperAttachment)
	mux.HandleFunc("DELETE /api/documents/{id}/attachments/{attachment}", s.deletePaperAttachment)
	mux.HandleFunc("GET /api/documents/{id}/attachments/{attachment}/file", s.downloadPaperAttachment)
	mux.HandleFunc("PUT /api/documents/{id}/note", s.saveDocumentNote)
	mux.HandleFunc("POST /api/documents/{id}/note-images", s.uploadNoteImage)
	mux.HandleFunc("PUT /api/documents/{id}/blocks/{block}/image", s.saveEPUBBlockRaster)
	mux.HandleFunc("GET /api/note-images/{name}", s.downloadNoteImage)
	mux.HandleFunc("POST /api/documents/{id}/metadata/lookup", s.lookupMetadata)
	mux.HandleFunc("POST /api/libraries/papers/title-translations", s.backfillPaperTitles)
	mux.HandleFunc("GET /api/processing", s.processingList)
	mux.HandleFunc("POST /api/translate-selection", s.translateSelection)
	mux.HandleFunc("GET /api/overviews", s.listOverviewStatuses)
	mux.HandleFunc("GET /api/documents/{id}/overview", s.getDocumentOverview)
	mux.HandleFunc("POST /api/documents/{id}/overview", s.requestDocumentOverview)
	mux.HandleFunc("DELETE /api/documents/{id}/overview/job", s.cancelDocumentOverview)
	mux.HandleFunc("POST /api/documents/{id}/processing", s.retryProcessing)
	mux.HandleFunc("GET /api/documents/{id}/assistance", s.getAssistance)
	mux.HandleFunc("POST /api/documents/{id}/assistance", s.setAssistance)
	mux.HandleFunc("POST /api/documents/{id}/translations/range", s.requestTranslationRange)
	mux.HandleFunc("POST /api/documents/{id}/translations/chapter", s.requestEPUBTranslationChapter)
	mux.HandleFunc("POST /api/documents/{id}/translations/chapter-status", s.translationChapterState)
	mux.HandleFunc("GET /api/documents/{id}/blocks", s.documentBlocks)
	mux.HandleFunc("GET /api/documents/{id}/language", s.documentLanguage)
	mux.HandleFunc("GET /api/documents/{id}/epub-blocks", s.epubBlocks)
	mux.HandleFunc("GET /api/documents/{id}/epub-chapters", s.epubChapters)
	mux.HandleFunc("GET /api/documents/{id}/epub-chapter", s.epubChapterHTML)
	mux.HandleFunc("GET /api/documents/{id}/translations", s.documentTranslations)
	mux.HandleFunc("GET /api/documents/{id}/translations/export", s.exportTranslation)
	mux.HandleFunc("POST /api/documents/{id}/translations/export", s.exportTranslation)
	mux.HandleFunc("POST /api/documents/{id}/export/epub", s.exportEPUB)
	mux.HandleFunc("GET /api/documents/{id}/translations/stream", s.streamTranslations)
	mux.HandleFunc("POST /api/documents/{id}/translations", s.requestTranslation)
	mux.HandleFunc("POST /api/documents/{id}/conversions", s.requestConversions)
	mux.HandleFunc("PATCH /api/documents/{id}", s.updateDocument)
	mux.HandleFunc("PUT /api/documents/{id}/cover", s.saveDocumentCover)
	mux.HandleFunc("DELETE /api/documents/{id}", s.deleteDocument)
	mux.HandleFunc("POST /api/documents/{id}/trash", s.trashDocument)
	mux.HandleFunc("POST /api/documents/{id}/merge", s.mergeDocuments)
	mux.HandleFunc("PUT /api/documents/{id}/related/{other}", s.relateDocuments)
	mux.HandleFunc("DELETE /api/documents/{id}/related/{other}", s.unrelateDocuments)
	mux.HandleFunc("POST /api/documents/{id}/restore", s.restoreDocument)
	mux.HandleFunc("GET /api/trash", s.trashList)
	mux.HandleFunc("DELETE /api/trash", s.emptyTrash)
	mux.HandleFunc("DELETE /api/trash/{id}", s.deleteTrashedDocument)
	mux.HandleFunc("POST /api/documents/{id}/classification", s.retryClassification)
	mux.HandleFunc("POST /api/documents/{id}/annotations/undo", s.undoAnnotation)
	mux.HandleFunc("GET /api/documents/{id}/annotations", s.annotations)
	mux.HandleFunc("GET /api/documents/{id}/annotations/stream", s.streamAnnotationChanges)
	mux.HandleFunc("POST /api/documents/{id}/annotations/recover", s.recoverAnnotations)
	mux.HandleFunc("POST /api/annotations/migrate-legacy", s.migrateLegacyAnnotations)
	mux.HandleFunc("POST /api/documents/{id}/annotations", s.recordAnnotation(s.saveAnnotation))
	mux.HandleFunc("PATCH /api/documents/{id}/annotations/{annotation}", s.recordAnnotation(s.updateAnnotationNote))
	mux.HandleFunc("DELETE /api/documents/{id}/annotations/{annotation}", s.recordAnnotation(func(w http.ResponseWriter, r *http.Request) {
		_, err := s.Store.DB.Exec("DELETE FROM annotations WHERE id=? AND document_id=?", r.PathValue("annotation"), r.PathValue("id"))
		if err != nil {
			fail(w, 500, "删除失败")
			return
		}
		w.WriteHeader(204)
	}))
	mux.HandleFunc("GET /api/documents/{id}/search", s.search)
	mux.HandleFunc("GET /api/documents/{id}/text", s.documentText)
	mux.HandleFunc("POST /api/documents/{id}/library-passage", s.resolveLibraryPassage)
	mux.HandleFunc("GET /api/search", s.librarySearch)
	mux.HandleFunc("GET /api/skills", s.listSkills)
	mux.HandleFunc("POST /api/skills", s.saveSkill)
	mux.HandleFunc("POST /api/skills/draft", s.draftSkill)
	mux.HandleFunc("GET /api/documents/{id}/messages", s.messages)
	mux.HandleFunc("GET /api/documents/{id}/messages/{message}/sources/{source}", s.validateChatEvidence)
	mux.HandleFunc("POST /api/documents/{id}/chat", s.chat)
	mux.HandleFunc("GET /api/chat-workspaces", s.listChatWorkspaces)
	mux.HandleFunc("POST /api/chat-workspaces", s.registerChatWorkspace)
	mux.HandleFunc("POST /api/chat-workspaces/default-directory", s.defaultChatWorkspaceDirectory)
	mux.HandleFunc("POST /api/chat-workspaces/choose-directory", s.chooseChatWorkspaceDirectory)
	mux.HandleFunc("PATCH /api/chat-workspaces/{workspace}", s.renameChatWorkspace)
	mux.HandleFunc("DELETE /api/chat-workspaces/{workspace}/sessions", s.deleteChatWorkspaceSessions)
	mux.HandleFunc("DELETE /api/chat-workspaces/{workspace}", s.removeChatWorkspace)
	mux.HandleFunc("GET /api/workbench/activity", s.listWorkbenchActivity)
	mux.HandleFunc("DELETE /api/workbench/activity/{run}", s.dismissWorkbenchActivity)
	mux.HandleFunc("GET /api/workbench/artifacts", s.listWorkbenchArtifacts)
	mux.HandleFunc("POST /api/workbench/artifacts", s.saveWorkbenchArtifact)
	mux.HandleFunc("GET /api/workbench/artifacts/{artifact}", s.getWorkbenchArtifact)
	mux.HandleFunc("PATCH /api/workbench/artifacts/{artifact}", s.updateWorkbenchArtifact)
	mux.HandleFunc("DELETE /api/workbench/artifacts/{artifact}", s.deleteWorkbenchReport)
	mux.HandleFunc("GET /api/workbench/artifacts/{artifact}/file", s.downloadWorkbenchArtifact)
	mux.HandleFunc("POST /api/workbench/artifacts/{artifact}/copy", s.copyWorkbenchArtifact)
	mux.HandleFunc("GET /api/workbench/automations", s.listWorkbenchAutomations)
	mux.HandleFunc("POST /api/workbench/automations", s.createWorkbenchAutomation)
	mux.HandleFunc("PATCH /api/workbench/automations/{automation}", s.updateWorkbenchAutomation)
	mux.HandleFunc("DELETE /api/workbench/automations/{automation}", s.deleteWorkbenchAutomation)
	mux.HandleFunc("POST /api/workbench/automations/{automation}/run", s.runWorkbenchAutomation)
	mux.HandleFunc("GET /api/workbench/automations/{automation}/runs", s.listWorkbenchAutomationRuns)
	mux.HandleFunc("GET /api/workbench/automations/runs", s.listWorkbenchAutomationRunsForSession)
	mux.HandleFunc("GET /api/documents/{id}/chat-sessions", s.listChatSessions)
	mux.HandleFunc("POST /api/documents/{id}/chat-sessions", s.createChatSession)
	mux.HandleFunc("PATCH /api/documents/{id}/chat-sessions/{session}", s.updateChatSession)
	mux.HandleFunc("DELETE /api/documents/{id}/chat-sessions/{session}", s.deleteChatSession)
	mux.HandleFunc("GET /api/documents/{id}/chat-sessions/{session}/messages", s.sessionMessages)
	mux.HandleFunc("POST /api/documents/{id}/chat-sessions/{session}/chat", s.chat)
	mux.HandleFunc("GET /api/documents/{id}/chat-sessions/{session}/runs/{run}/events", s.sessionRunEvents)
	mux.HandleFunc("GET /api/documents/{id}/chat-sessions/{session}/runs/{run}/read-sources/{attempt}/{source}", s.sessionRunReadSource)
	mux.HandleFunc("POST /api/documents/{id}/chat-sessions/{session}/runs/{run}/cancel", s.cancelSessionRun)
	mux.HandleFunc("POST /api/documents/{id}/chat-sessions/{session}/runs/{run}/continue", s.continueSessionRun)
	mux.HandleFunc("POST /api/documents/{id}/chat-sessions/{session}/runs/{run}/steer", s.steerSessionRun)
	mux.HandleFunc("POST /api/documents/{id}/chat-sessions/{session}/runs/{run}/approvals/{approval}", s.resolveApproval)
	mux.HandleFunc("GET /api/chat-sessions", s.listChatSessions)
	mux.HandleFunc("GET /api/chat-sessions/{session}", s.getChatSession)
	mux.HandleFunc("POST /api/chat-sessions", s.createChatSession)
	mux.HandleFunc("PATCH /api/chat-sessions/{session}", s.updateChatSession)
	mux.HandleFunc("DELETE /api/chat-sessions/{session}", s.deleteChatSession)
	mux.HandleFunc("POST /api/chat-sessions/{session}/fork", s.forkChatSession)
	mux.HandleFunc("GET /api/chat-sessions/{session}/messages", s.sessionMessages)
	mux.HandleFunc("POST /api/chat-sessions/{session}/messages/{message}/folder-plan/apply", s.applyLibraryFolderPlan)
	mux.HandleFunc("POST /api/chat-sessions/{session}/chat", s.chat)
	mux.HandleFunc("GET /api/chat-sessions/{session}/runs/{run}/events", s.sessionRunEvents)
	mux.HandleFunc("GET /api/chat-sessions/{session}/runs/{run}/read-sources/{attempt}/{source}", s.sessionRunReadSource)
	mux.HandleFunc("POST /api/chat-sessions/{session}/runs/{run}/cancel", s.cancelSessionRun)
	mux.HandleFunc("POST /api/chat-sessions/{session}/runs/{run}/continue", s.continueSessionRun)
	mux.HandleFunc("POST /api/chat-sessions/{session}/runs/{run}/steer", s.steerSessionRun)
	mux.HandleFunc("POST /api/chat-sessions/{session}/runs/{run}/approvals/{approval}", s.resolveApproval)
	mux.HandleFunc("GET /api/providers", s.providers)
	mux.HandleFunc("POST /api/ai/auth/{provider}", s.loginPiProvider)
	mux.HandleFunc("DELETE /api/ai/auth/{provider}", s.logoutPiProvider)
	mux.HandleFunc("GET /api/documents/{id}/processing-usage", s.processingUsage)
	mux.HandleFunc("GET /api/documents/{id}/chat-usage", s.chatUsage)
	mux.HandleFunc("GET /api/ai/config", s.getAIConfig)
	mux.HandleFunc("GET /api/ai/models", s.agentModels)
	mux.HandleFunc("GET /api/ai/quota", s.agentQuota)
	mux.HandleFunc("PUT /api/ai/config", s.putAIConfig)
	mux.HandleFunc("POST /api/ai/test/{provider}", s.testConnection)
	mux.HandleFunc("POST /api/libraries/{library}/tags", s.changeLibraryLabels("tags"))
	mux.HandleFunc("POST /api/libraries/{library}/folders", s.changeLibraryLabels("folders"))
	mux.HandleFunc("GET /api/preferences/{key}", s.preferences)
	mux.HandleFunc("PUT /api/preferences/{key}", s.savePreferences)
	mux.HandleFunc("GET /api/ocr", s.getOCR)
	mux.HandleFunc("POST /api/ocr", s.updateOCR)
	mux.HandleFunc("GET /api/gpu", s.getGPU)
	mux.HandleFunc("POST /api/gpu", s.updateGPU)
	mux.HandleFunc("GET /api/settings", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("startup") == "1" && len(s.startupSettings) > 0 {
			respond(w, 200, s.startupSettings)
			return
		}
		var value string
		err := s.Store.DB.QueryRow("SELECT value FROM settings WHERE key='neoread'").Scan(&value)
		if err != nil {
			respond(w, 200, map[string]any{})
			return
		}
		respond(w, 200, json.RawMessage(value))
	})
	mux.HandleFunc("PUT /api/settings", func(w http.ResponseWriter, r *http.Request) {
		var v map[string]any
		if !decode(w, r, &v) {
			return
		}
		for _, key := range []string{"formulaOriginal", "tableOriginal"} {
			if value, exists := v[key]; exists {
				if _, ok := value.(bool); !ok {
					fail(w, 400, "原图显示设置必须为布尔值")
					return
				}
			}
		}
		if value, exists := v["translationFailureDetails"]; exists {
			if _, ok := value.(bool); !ok {
				fail(w, 400, "保存翻译失败详情必须为布尔值")
				return
			}
		}
		if value, exists := v["autoGenerateOverview"]; exists {
			if _, ok := value.(bool); !ok {
				fail(w, 400, "自动概要设置必须为布尔值")
				return
			}
		}
		if value, exists := v["autoTranslatePDF"]; exists {
			if _, ok := value.(bool); !ok {
				fail(w, 400, "自动翻译设置必须为布尔值")
				return
			}
		}
		if value, exists := v["autoTranslateMaxPages"]; exists {
			n, ok := value.(float64)
			if !ok || n < 0 || n > 150 || n != float64(int(n)) || int(n)%10 != 0 {
				fail(w, 400, "自动翻译页数须为 0—150 之间的 10 的整数倍")
				return
			}
		}
		if value, exists := v["primaryLanguage"]; exists {
			language, ok := value.(string)
			if !ok || !validPrimaryLanguage(language) {
				fail(w, 400, "首语言须为 zh 或 en")
				return
			}
		}
		// Figure confidence is tuned in the processor and no longer a setting.
		delete(v, "layoutPanelConfidence")
		delete(v, "figurePanelConfidence")
		// The document context follows the model's window; the manual cap is gone.
		delete(v, "documentContextTokens")
		// Documents always open in tabs; the old switch is no longer read.
		delete(v, "documentTabs")
		if value, exists := v["formulaConcurrency"]; exists {
			n, ok := value.(float64)
			if !ok || n < minFormulaConcurrency || n > maxFormulaConcurrency || n != float64(int(n)) {
				fail(w, 400, "公式与表格转换并发数须为 1—5 的整数")
				return
			}
		}
		if value, exists := v["documentTranslationConcurrency"]; exists {
			n, ok := value.(float64)
			if !ok || n < 1 || n > maxDocumentConcurrency || n != float64(int(n)) {
				fail(w, 400, "同时翻译篇数须为 1—5 的整数")
				return
			}
		}
		if value, exists := v["textTranslationConcurrency"]; exists {
			n, ok := value.(float64)
			if !ok || n < minTextConcurrency || n > maxTextConcurrency || n != float64(int(n)) {
				fail(w, 400, "文本翻译并发数须为 1—5 的整数")
				return
			}
		}
		b, _ := json.Marshal(v)
		// Unchanged image preferences are omitted by other windows. Preserve
		// the latest stored booleans in the same statement as the write.
		var saved string
		err := s.Store.DB.QueryRow(`INSERT INTO settings VALUES('neoread',?)
			ON CONFLICT(key) DO UPDATE SET value=json_insert(excluded.value,
				'$.formulaOriginal', json(coalesce(settings.value -> '$.formulaOriginal','true')),
				'$.tableOriginal', json(coalesce(settings.value -> '$.tableOriginal','true')))
			RETURNING value`, string(b)).Scan(&saved)
		if err != nil {
			fail(w, 500, "设置保存失败")
			return
		}
		if v["formulaOriginal"] != nil || v["tableOriginal"] != nil {
			// Suspended rows stay pending so switching recognition back on can resume them.
			s.refreshConversionDocuments(`SELECT DISTINCT document_id FROM translations
				WHERE status='pending' AND json_extract(body,'$.conversion') IN ('formula','table')`, false)
		}
		respond(w, 200, json.RawMessage(saved))
	})
	mux.HandleFunc("GET /pub/{cap}/{id}/{resource...}", s.resource)
	if s.Web != "" {
		mux.Handle("/", webAssets(s.Web))
	}
	return s.diagnosticHTTP(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, _, err := net.SplitHostPort(r.Host)
		if err != nil {
			host = r.Host
		}
		if host != "127.0.0.1" && host != "localhost" {
			fail(w, 403, "invalid host")
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" {
			u, e := url.Parse(origin)
			if e != nil || u.Scheme != "http" || (u.Host != r.Host && u.Host != "127.0.0.1:5173") {
				fail(w, 403, "invalid origin")
				return
			}
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self' blob: 'unsafe-inline'; style-src 'self' blob: 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data: blob:; frame-src 'self' blob:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'")
		if strings.HasPrefix(r.URL.Path, "/api/") && r.URL.Path != "/api/health" {
			provided := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
			if subtle.ConstantTimeCompare([]byte(provided), []byte(s.Token)) != 1 {
				fail(w, 401, "请使用启动时提供的 NeoRead 地址")
				return
			}
		}
		// Recovery may update queued jobs. Keep mutations from racing recovery;
		// local reads and independent environment delivery remain available.
		if s.processingReady != nil && r.Method != http.MethodGet && r.Method != http.MethodHead && strings.HasPrefix(r.URL.Path, "/api/") &&
			r.URL.Path != "/api/settings" && r.URL.Path != "/api/health" &&
			r.URL.Path != "/api/diagnostics/events" && !strings.HasPrefix(r.URL.Path, "/api/desktop-runtime/") {
			select {
			case <-s.processingReady:
			case <-r.Context().Done():
				return
			}
		}
		mux.ServeHTTP(w, r)
	}))
}

// webAssets serves the built renderer. Chromium only runs an ES module or a
// module worker when the response carries a JavaScript MIME type, and host MIME
// databases map ".mjs" to "text/plain" often enough that Go special-cases ".js"
// alone (golang/go#32350), so the types the bundle depends on are pinned here
// instead of being looked up.
func webAssets(root string) http.Handler {
	files := http.FileServer(http.Dir(root))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if contentType := webContentType(r.URL.Path); contentType != "" {
			w.Header().Set("Content-Type", contentType)
		}
		files.ServeHTTP(w, r)
	})
}
func webContentType(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".css":
		return "text/css; charset=utf-8"
	case ".html":
		return "text/html; charset=utf-8"
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".wasm":
		return "application/wasm"
	}
	return ""
}
func (s *Server) importDocument(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxImportBytes+(1<<20))
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		fail(w, 400, "文件超过 2 GB 或上传无效")
		return
	}
	defer r.MultipartForm.RemoveAll()
	library := r.FormValue("library")
	if library == "" {
		library = "books"
	}
	if !validLibrary(library) {
		fail(w, 400, "未知书库")
		return
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		fail(w, 400, "请选择 EPUB 或 PDF")
		return
	}
	defer file.Close()
	kind := strings.TrimPrefix(strings.ToLower(filepath.Ext(header.Filename)), ".")
	if kind != "epub" && kind != "pdf" {
		fail(w, 400, "仅支持 EPUB 和 PDF")
		return
	}
	temp, err := os.CreateTemp(s.Store.Root, "import-*")
	if err != nil {
		fail(w, 500, "无法保存文件")
		return
	}
	defer os.Remove(temp.Name())
	defer temp.Close()
	if _, err = io.Copy(temp, file); err != nil {
		fail(w, 400, "上传未完成")
		return
	}
	if err = temp.Close(); err != nil {
		fail(w, 500, "保存失败")
		return
	}
	d, status, err := s.importFileToCategory(r.Context(), temp.Name(), header.Filename, library, r.FormValue("allowLarge") == "1", r.FormValue("folder"), r.FormValue("smartCategory"))
	var large importError
	if errors.As(err, &large) && large.code != "" {
		respond(w, status, map[string]any{"error": large.message, "code": large.code, "pages": large.pages})
		return
	}
	if err != nil {
		fail(w, status, err.Error())
		return
	}
	if status < 300 {
		// Open windows reload the library when the revision changes, so files
		// imported from the command line appear without a restart.
		s.connectorRevision.Add(1)
	}
	respond(w, status, d)
}

type importError struct {
	status  int
	message string
	// code and pages describe a long paper the reader may import as a book.
	code  string
	pages int
}

func (e importError) Error() string { return e.message }

// Keep the HTTP import error contract while exposing a safe failure boundary to
// callers that do not go through the HTTP handler.
type documentImportFailure struct {
	importError
	phase, reason string
}

func (e documentImportFailure) Unwrap() error { return e.importError }

// importFile moves a completed temporary file into the library. An identical
// file returns the existing document, whichever library holds it.
// A long paper is imported only after the reader confirms (allowLarge).
func (s *Server) importFile(ctx context.Context, temp, filename, library string, allowLarge bool) (Document, int, error) {
	return s.importFileToCategory(ctx, temp, filename, library, allowLarge, "", "")
}

func (s *Server) importFileToCategory(ctx context.Context, temp, filename, library string, allowLarge bool, folder, smartCategory string) (Document, int, error) {
	s.importMu.Lock()
	defer s.importMu.Unlock()
	kind := strings.TrimPrefix(strings.ToLower(filepath.Ext(filename)), ".")
	failure := func(status int, phase, reason, message string) (Document, int, error) {
		return Document{}, status, documentImportFailure{importError{status: status, message: message}, phase, reason}
	}
	if err := ctx.Err(); err != nil {
		return Document{}, http.StatusRequestTimeout, err
	}
	tags, categoryErr := s.importCategoryTags(library, folder, smartCategory)
	if categoryErr != nil {
		return failure(400, "validate", "invalid_category", categoryErr.Error())
	}
	f, err := os.Open(temp)
	if err != nil {
		return failure(500, "validate", "staged_open_failed", "无法验证文件")
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return failure(500, "validate", "staged_stat_failed", "无法验证文件大小")
	}
	if info.Size() > maxImportBytes {
		f.Close()
		return failure(400, "validate", "file_too_large", "文件超过 2 GB")
	}
	hash := sha256.New()
	size, err := io.Copy(hash, f)
	f.Close()
	if err != nil {
		return failure(500, "validate", "staged_hash_read_failed", "无法验证文件")
	}
	docID := hex.EncodeToString(hash.Sum(nil))[:32]
	if d, e := s.Store.Document(docID); e == nil {
		if err := authorizeScopedLibraryImport(ctx, d); err != nil {
			return Document{}, http.StatusForbidden, err
		}
		// Importing a file again brings it back from the trash.
		if d, err = s.restore(docID); err != nil {
			return failure(500, "restore", "document_restore_failed", "无法恢复回收站中的文档")
		}
		if err = s.Store.enqueueDocument(d); err != nil {
			return failure(500, "restore", "existing_job_queue_failed", "无法创建解析任务")
		}
		return d, 200, nil
	} else if !errors.Is(e, sql.ErrNoRows) {
		return failure(500, "lookup", "existing_document_lookup_failed", "无法核对书库中的已有文档")
	}
	if kind == "pdf" {
		f, e := os.Open(temp)
		if e != nil {
			return failure(500, "validate", "staged_open_failed", "无法验证文件")
		}
		head := make([]byte, 5)
		_, e = io.ReadFull(f, head)
		f.Close()
		if e != nil || string(head) != "%PDF-" {
			return failure(400, "validate", "invalid_pdf", "文件不是有效的 PDF")
		}
	}
	if library == "papers" {
		if reason := paperLimit(kind, size, temp); reason != "" {
			return failure(400, "validate", "unsupported_library_type", reason)
		}
		pages, _ := pdfPageCount(temp)
		if largePaper(pages, size) && !allowLarge {
			return Document{}, 409, documentImportFailure{
				importError{409, "检测到 PDF 过大，请确认是否是论文？如果是图书类，请导入图书库。", "large-paper", pages},
				"validate", "large_paper_confirmation_required",
			}
		}
	}
	d := Document{ID: docID, Type: kind, Title: strings.TrimSuffix(filepath.Base(filename), filepath.Ext(filename)), Size: size, CreatedAt: now(), LastOpenedAt: "", Library: library}
	d.Category, d.CategorySource, d.ClassificationStatus, d.Tags, d.Folders = "article", "default", "pending", tags, []string{}
	if kind == "pdf" && library == "books" {
		// Classification reads parsed text, which books gain chapter by chapter.
		d.ClassificationStatus = "idle"
	}
	if kind == "epub" {
		d.Category = "book"
	}
	if folder != "" {
		d.Folders = []string{folder}
	}
	if library == "papers" {
		// The library choice is the user's classification; no AI guess is needed.
		d.Category, d.CategorySource, d.ClassificationStatus = "paper", "manual", "done"
	}
	var texts map[string]string
	metadata := "{}"
	if library == "papers" {
		// Papers imported from files look up their metadata once parsed.
		metadata = `{"lookup":"pending"}`
	}
	cache := filepath.Join(s.Store.Root, "cache", docID)
	success := false
	defer func() {
		if !success {
			_ = os.RemoveAll(cache)
		}
	}()
	if kind == "epub" {
		m, t, e := prepareEPUB(ctx, temp, cache)
		if e != nil {
			reason := "invalid_epub"
			var fileError *os.PathError
			if errors.As(e, &fileError) {
				if relative, relErr := filepath.Rel(cache, fileError.Path); relErr == nil && filepath.IsLocal(relative) {
					reason = "epub_cache_write_failed"
				} else {
					reason = "epub_source_read_failed"
				}
			}
			return failure(400, "prepare_epub", reason, "EPUB 无法导入："+e.Error())
		}
		texts = t
		book := PaperMetadata{}
		book.Merge(epubBookMetadata(m), "file")
		if library == "papers" {
			book.Lookup = "pending"
		}
		b, _ := json.Marshal(book)
		metadata = string(b)
		if metadata, ok := m["metadata"].(map[string]any); ok {
			if title, ok := metadata["title"].(string); ok && title != "" {
				d.Title = title
			}
			if authors, ok := metadata["author"].([]any); ok {
				names := []string{}
				for _, a := range authors {
					if author, ok := a.(map[string]any); ok {
						if n, ok := author["name"].(string); ok {
							names = append(names, n)
						}
					}
				}
				d.Author = strings.Join(names, ", ")
			}
		}
	}
	dest := s.Store.File(d)
	if err = os.Rename(temp, dest); err != nil {
		return failure(500, "save_original", "original_rename_failed", "无法保存原文件")
	}
	tx, err := s.Store.DB.Begin()
	if err != nil {
		_ = os.Remove(dest)
		return failure(500, "persist", "transaction_begin_failed", "无法写入书库")
	}
	defer tx.Rollback()
	folders, _ := json.Marshal(d.Folders)
	tagJSON, _ := json.Marshal(d.Tags)
	persistReason := "document_insert_failed"
	_, err = tx.Exec("INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,category,category_source,classification_status,library,metadata,folders,tags) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)", d.ID, d.Type, d.Title, d.Author, d.Size, d.CreatedAt, d.LastOpenedAt, d.Category, d.CategorySource, d.ClassificationStatus, d.Library, metadata, string(folders), string(tagJSON))
	if err == nil {
		persistReason = "epub_index_write_failed"
		for href, text := range texts {
			_, err = tx.Exec("INSERT INTO search_index(document_id,href,content) VALUES(?,?,?)", d.ID, href, text)
			if err != nil {
				break
			}
		}
	}
	if err == nil {
		persistReason = "processing_job_write_failed"
		var settings string
		_ = tx.QueryRow("SELECT value FROM settings WHERE key='neoread'").Scan(&settings)
		p := initialDocumentProcessing(d, settings)
		b, _ := json.Marshal(p)
		_, err = tx.Exec("INSERT INTO document_processing(document_id,phase,status,body) VALUES(?,?,?,?)", d.ID, p.Phase, p.Status, b)
		if err == nil {
			persistReason = "overview_job_write_failed"
			err = queueImportedOverview(tx, d.ID, settings)
		}
	}
	if err == nil {
		persistReason = "corpus_job_write_failed"
		_, err = tx.Exec("INSERT INTO document_corpus_jobs(document_id,status) VALUES(?,'queued')", d.ID)
	}
	if err == nil {
		persistReason = "transaction_commit_failed"
		err = tx.Commit()
	}
	if err != nil {
		_ = os.Remove(dest)
		return failure(500, "persist", persistReason, "书库保存失败")
	}
	success = true
	s.sealOriginal(dest)
	s.Store.wakeCorpusWorker()
	if saved, e := s.Store.Document(d.ID); e == nil {
		d = saved
	}
	if d.Library == "papers" {
		s.onWorkbenchPaperImported(d.ID)
	}
	return d, 201, nil
}
func validLocation(data json.RawMessage, kind string) bool {
	var l struct {
		Type        string  `json:"type"`
		Page        int     `json:"page"`
		Href        string  `json:"href"`
		Locator     string  `json:"locator"`
		Progression float64 `json:"progression"`
	}
	if json.Unmarshal(data, &l) != nil || l.Type != kind {
		return false
	}
	if kind == "pdf" {
		return l.Page > 0
	}
	_, err := safeResource(l.Href)
	return l.Href != "" && err == nil && l.Progression >= 0 && l.Progression <= 1 && validEPUBLocator(l.Locator, l.Href) && validEPUBTranslationLocations(data) && validEPUBBlockLocation(data)
}
func (s *Server) updateDocument(w http.ResponseWriter, r *http.Request) {
	var v struct {
		Title           json.RawMessage            `json:"title"`
		Author          json.RawMessage            `json:"author"`
		Category        json.RawMessage            `json:"category"`
		Tags            json.RawMessage            `json:"tags"`
		Folders         json.RawMessage            `json:"folders"`
		ExpectedFolders []string                   `json:"expectedFolders"`
		Favorite        *bool                      `json:"favorite"`
		Progress        json.RawMessage            `json:"progress"`
		Percentage      *float64                   `json:"percentage"`
		Library         *string                    `json:"library"`
		Metadata        map[string]json.RawMessage `json:"metadata"`
		Status          *string                    `json:"readingStatus"`
	}
	if !decode(w, r, &v) {
		return
	}
	// Metadata patches must start from the latest saved snapshot, including
	// dismissals made in other windows. Keep progress-only writes lightweight.
	var tx *sql.Tx
	var err error
	read, write := s.Store.DB.QueryRow, s.Store.DB.Exec
	if v.Metadata != nil || v.Title != nil || v.Library != nil {
		tx, err = s.Store.DB.BeginTx(r.Context(), nil)
		if err != nil {
			fail(w, 500, "保存失败")
			return
		}
		defer tx.Rollback()
		read, write = tx.QueryRow, tx.Exec
	}
	d, err := scanDocument(read(`SELECT `+documentColumns+` FROM documents WHERE id=?`, r.PathValue("id")))
	if err != nil {
		fail(w, 404, "文档不存在")
		return
	}
	var title, author, category, tags, folders, library, metadata any
	if v.Title != nil {
		title, err = metadataText(v.Title, 300, false)
		if err != nil {
			fail(w, 400, "标题须为 1–300 个字符，不能包含控制字符")
			return
		}
	}
	if v.Author != nil {
		author, err = metadataText(v.Author, 200, true)
		if err != nil {
			fail(w, 400, "作者最多 200 个字符，不能包含控制字符")
			return
		}
	}
	if v.Metadata != nil || v.Title != nil {
		m := d.Metadata
		if err = m.ApplyManual(v.Metadata); err != nil {
			fail(w, 400, err.Error())
			return
		}
		if v.Title != nil {
			if title == m.SuggestedTitle {
				m.SuggestedTitle = ""
			}
			if m.Sources == nil {
				m.Sources = map[string]string{}
			}
			m.Sources["title"] = "manual"
		}
		if _, ok := v.Metadata["creators"]; ok && v.Author == nil {
			author = CreatorNames(m.Creators)
		}
		b, _ := json.Marshal(m)
		metadata = string(b)
	}
	if v.Status != nil && !validReadingStatus(*v.Status) {
		fail(w, 400, "阅读状态须为未读、在读或已读")
		return
	}
	if v.Category != nil {
		var c string
		if json.Unmarshal(v.Category, &c) != nil || !validCategory(c) {
			fail(w, 400, "类型必须为书籍、文章或论文")
			return
		}
		category = c
	}
	if v.Tags != nil {
		normalized, e := normalizeTags(v.Tags)
		if e != nil {
			fail(w, 400, e.Error())
			return
		}
		b, _ := json.Marshal(normalized)
		tags = string(b)
	}
	if v.Folders != nil {
		normalized, e := normalizeTags(v.Folders)
		if e != nil {
			fail(w, 400, "分类必须为数组，最多 30 个，每个 1–40 个字符")
			return
		}
		b, _ := json.Marshal(normalized)
		folders = string(b)
	}
	if v.Library != nil {
		if !validLibrary(*v.Library) {
			fail(w, 400, "未知书库")
			return
		}
		if *v.Library == "papers" && d.Library != "papers" {
			if reason := paperLimit(d.Type, d.Size, s.Store.File(d)); reason != "" {
				fail(w, 400, reason)
				return
			}
			// Moving into the paper library is an explicit classification.
			if category == nil {
				category = "paper"
			}
			if metadata == nil && d.Metadata.Lookup == "" {
				m := d.Metadata
				m.Lookup = "pending"
				b, _ := json.Marshal(m)
				metadata = string(b)
			}
		}
		library = *v.Library
	}
	if v.Progress != nil {
		if !validLocation(v.Progress, d.Type) {
			fail(w, 400, "无效阅读位置")
			return
		}
		d.Progress = v.Progress
	}
	if v.Percentage != nil {
		if *v.Percentage < 0 || *v.Percentage > 1 {
			fail(w, 400, "无效进度")
			return
		}
		d.Percentage = *v.Percentage
	}
	if v.Favorite != nil {
		d.Favorite = *v.Favorite
	}
	var openedAt any
	// Organization and favorites must not move a document into recent reading.
	if v.Progress != nil || v.Percentage != nil || (v.Favorite == nil && v.Category == nil && v.Tags == nil && v.Folders == nil && v.Title == nil && v.Author == nil && v.Library == nil && v.Metadata == nil && v.Status == nil) {
		openedAt = now()
	}
	var progress any
	if v.Progress != nil {
		progress = string(v.Progress)
	}
	// Check the current status at write time so a progress save cannot undo a concurrent manual mark.
	query := `UPDATE documents SET title=COALESCE(?,title),author=COALESCE(?,author),favorite=COALESCE(?,favorite),progress=COALESCE(?,progress),percentage=COALESCE(?,percentage),last_opened_at=COALESCE(?,last_opened_at),category=COALESCE(?,category),tags=COALESCE(?,tags),folders=COALESCE(?,folders),library=COALESCE(?,library),metadata=COALESCE(?,metadata),
		reading_status=COALESCE(?,CASE WHEN reading_status='unread' AND ?>0 THEN 'reading' ELSE reading_status END),
		category_source=CASE WHEN ? IS NOT NULL THEN 'manual' ELSE category_source END,classification_status=CASE WHEN ? IS NOT NULL THEN 'done' ELSE classification_status END,classification_error=CASE WHEN ? IS NOT NULL THEN '' ELSE classification_error END WHERE id=?`
	args := []any{title, author, v.Favorite, progress, v.Percentage, openedAt, category, tags, folders, library, metadata, v.Status, v.Percentage, category, category, category, d.ID}
	if v.ExpectedFolders != nil {
		if v.Folders == nil {
			fail(w, 400, "须同时指定分类")
			return
		}
		// Compare the membership snapshot in the write itself: a folder migration
		// may commit between loading the document and updating it.
		expected, _ := json.Marshal(v.ExpectedFolders)
		query += " AND (SELECT json_group_array(value) FROM json_each(folders)) = (SELECT json_group_array(value) FROM json_each(?))"
		args = append(args, string(expected))
	}
	result, err := write(query, args...)
	if err != nil || (tx != nil && tx.Commit() != nil) {
		fail(w, 500, "保存失败")
		return
	}
	if v.ExpectedFolders != nil {
		changed, err := result.RowsAffected()
		if err != nil {
			fail(w, 500, "无法确认分类更新")
			return
		}
		if changed == 0 {
			fail(w, 409, "论文归属已变更，请按最新分类重试")
			return
		}
	}
	d, err = s.Store.Document(d.ID)
	if err != nil {
		fail(w, 500, "无法读取文档")
		return
	}
	if openedAt != nil && v.Progress == nil && v.Percentage == nil {
		s.probeCachedScan(d, 0)
	}
	respond(w, 200, d)
}
func (s *Server) annotations(w http.ResponseWriter, r *http.Request) {
	items, err := s.Store.documentAnnotations(r.Context(), r.PathValue("id"))
	if err != nil {
		fail(w, 500, "无法读取批注")
		return
	}
	respond(w, 200, items)
}

func (s *Store) documentAnnotations(ctx context.Context, documentID string) ([]json.RawMessage, error) {
	rows, err := s.DB.QueryContext(ctx, "SELECT body FROM annotations WHERE document_id=? ORDER BY rowid", documentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []json.RawMessage{}
	for rows.Next() {
		var b string
		if err = rows.Scan(&b); err != nil {
			return nil, err
		}
		items = append(items, json.RawMessage(b))
	}
	return items, rows.Err()
}

func (s *Server) saveAnnotation(w http.ResponseWriter, r *http.Request) {
	d, err := s.Store.Document(r.PathValue("id"))
	if err != nil {
		fail(w, 404, "文档不存在")
		return
	}
	var a Annotation
	if !decode(w, r, &a) {
		return
	}
	if !validLocation(a.Location, d.Type) || !validAnnotationKind(a, d.Type) {
		fail(w, 400, "批注类型或位置无效")
		return
	}
	a.ID = id()
	a.DocumentID = d.ID
	a.CreatedAt = now()
	a.Resolved = false
	// New cards open at their default place; the first drag stores one.
	a.Card = nil
	// A chat answer saved as a note links its answer in the same write.
	// Questions link their answer later, when it is asked.
	if a.AnswerID != "" {
		if a.Kind != "note" {
			fail(w, 400, "只有批注可以关联回答")
			return
		}
		var exists int
		if err := s.Store.DB.QueryRow("SELECT count(*) FROM messages WHERE id=? AND document_id=? AND json_extract(body,'$.role')='assistant'", a.AnswerID, d.ID).Scan(&exists); err != nil {
			fail(w, 500, "无法读取回答")
			return
		} else if exists == 0 {
			fail(w, 400, "回答不存在")
			return
		}
		// Each answer becomes one note, even from another window or a repeated
		// click; recordAnnotation holds annotationMu, so this check and the
		// insert below cannot interleave.
		var body string
		switch err := s.Store.DB.QueryRow("SELECT body FROM annotations WHERE document_id=? AND json_extract(body,'$.kind')='note' AND json_extract(body,'$.answerId')=? ORDER BY rowid LIMIT 1", d.ID, a.AnswerID).Scan(&body); {
		case err == nil:
			var existing Annotation
			if err := json.Unmarshal([]byte(body), &existing); err != nil {
				fail(w, 500, "无法读取批注")
				return
			}
			respond(w, 200, annotationSaveResult{Annotation: existing})
			return
		case !errors.Is(err, sql.ErrNoRows):
			fail(w, 500, "无法读取批注")
			return
		}
	}
	var location struct {
		Translation *translationMark `json:"translation"`
	}
	json.Unmarshal(a.Location, &location)
	if location.Translation != nil {
		if m, e := s.readTranslationSource(d.ID); e == nil {
			if translations, e := s.visibleTranslations(d.ID, m); e == nil {
				a = enrichTranslationAnnotation(a, translations)
			}
		}
	}
	result, err := s.Store.saveAnnotation(a)
	if err != nil {
		fail(w, 500, "批注保存失败")
		return
	}
	respond(w, 201, result)
}
func (s *Server) resource(w http.ResponseWriter, r *http.Request) {
	if subtle.ConstantTimeCompare([]byte(r.PathValue("cap")), []byte(s.Token)) != 1 {
		fail(w, 403, "invalid capability")
		return
	}
	d, err := s.Store.Document(r.PathValue("id"))
	if err != nil {
		fail(w, 404, "文档不存在")
		return
	}
	name := r.PathValue("resource")
	if name == coverResource {
		s.documentCover(w, r, d)
		return
	}
	if d.Type == "pdf" {
		if name == "snapshot.html" {
			s.connectorSnapshot(w, r, d.ID)
			return
		}
		if strings.HasPrefix(name, "assets/") && strings.HasSuffix(name, ".png") {
			blockID := strings.TrimSuffix(strings.TrimPrefix(name, "assets/"), ".png")
			s.blockImage(w, r, d.ID, blockID)
			return
		}
		if name != "original.pdf" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/pdf")
		http.ServeFile(w, r, s.Store.File(d))
		return
	}
	// EPUB image blocks are served as PNG at the same path as PDF blocks; the
	// generated ID cannot name a publication's own file.
	if blockID, ok := strings.CutSuffix(strings.TrimPrefix(name, "assets/"), ".png"); ok && strings.HasPrefix(name, "assets/") && epubBlockIDPattern.MatchString(blockID) {
		s.blockImage(w, r, d.ID, blockID)
		return
	}
	name, err = safeResource(name)
	if err != nil {
		fail(w, 400, "无效资源路径")
		return
	}
	cache := filepath.Join(s.Store.Root, "cache", d.ID)
	if name == "manifest.json" {
		data, e := os.ReadFile(filepath.Join(cache, name))
		if e != nil {
			fail(w, 404, "目录不可用")
			return
		}
		var m map[string]any
		_ = json.Unmarshal(data, &m)
		m["links"] = []map[string]string{{"rel": "self", "href": "http://" + r.Host + r.URL.Path, "type": "application/webpub+json"}, {"rel": "http://readium.org/positions", "href": "positions.json", "type": "application/vnd.readium.position-list+json"}}
		respond(w, 200, m)
		return
	}
	if name == "positions.json" {
		data, err := os.ReadFile(filepath.Join(cache, name))
		var list struct {
			Positions []json.RawMessage `json:"positions"`
		}
		if err != nil || json.Unmarshal(data, &list) != nil || len(list.Positions) == 0 {
			fail(w, 404, "EPUB 阅读位置不可用")
			return
		}
		// Older caches omitted total, which Readium requires to load positions.
		respond(w, 200, map[string]any{"total": len(list.Positions), "positions": list.Positions})
		return
	}
	ext := strings.ToLower(filepath.Ext(name))
	if ext == ".js" {
		http.NotFound(w, r)
		return
	}
	ct := mime.TypeByExtension(ext)
	if ext == ".xhtml" {
		ct = "text/html; charset=utf-8"
	}
	if ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	http.ServeFile(w, r, filepath.Join(cache, filepath.FromSlash(name)))
}
func (s *Server) search(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		respond(w, 200, []any{})
		return
	}
	query := "\"" + strings.ReplaceAll(q, "\"", "\"\"") + "\""
	rows, err := s.Store.DB.Query("SELECT href,content FROM search_index WHERE document_id=? AND (search_index MATCH ?) LIMIT 100", r.PathValue("id"), query)
	if err != nil {
		fail(w, 500, "搜索失败")
		return
	}
	type hit struct{ href, text string }
	hits := []hit{}
	seen := map[string]bool{}
	for rows.Next() {
		var h hit
		if rows.Scan(&h.href, &h.text) == nil {
			hits = append(hits, h)
			seen[h.href] = true
		}
	}
	rows.Close()
	// unicode61 does not segment CJK words. A literal substring fallback also
	// supports short Chinese queries; percent and underscore are escaped.
	literal := strings.NewReplacer("\\", "\\\\", "%", "\\%", "_", "\\_").Replace(q)
	rows, err = s.Store.DB.Query("SELECT href,content FROM search_index WHERE document_id=? AND content LIKE ? ESCAPE '\\' LIMIT 100", r.PathValue("id"), "%"+literal+"%")
	if err != nil {
		fail(w, 500, "搜索失败")
		return
	}
	defer rows.Close()
	for rows.Next() {
		var h hit
		if rows.Scan(&h.href, &h.text) == nil && !seen[h.href] {
			hits = append(hits, h)
		}
	}
	out := []any{}
	for _, h := range hits {
		runes := []rune(h.text)
		lower := strings.ToLower(h.text)
		index := strings.Index(lower, strings.ToLower(q))
		start := 0
		if index >= 0 {
			start = len([]rune(lower[:index])) - 35
		}
		if start < 0 {
			start = 0
		}
		end := min(len(runes), start+150)
		excerpt := string(runes[start:end])
		out = append(out, map[string]any{"id": h.href, "excerpt": excerpt, "location": map[string]any{"type": "epub", "href": h.href, "quote": q}})
		if len(out) == 100 {
			break
		}
	}
	respond(w, 200, out)
}
func (s *Server) messages(w http.ResponseWriter, r *http.Request) {
	var defaultID string
	if s.Store.DB.QueryRow("SELECT id FROM chat_sessions WHERE document_id=? ORDER BY rowid LIMIT 1", r.PathValue("id")).Scan(&defaultID) == nil {
		r.SetPathValue("session", defaultID)
		s.sessionMessages(w, r)
		return
	}
	rows, err := s.Store.DB.Query("SELECT body FROM messages WHERE document_id=? ORDER BY created_at", r.PathValue("id"))
	if err != nil {
		fail(w, 500, "读取对话失败")
		return
	}
	defer rows.Close()
	out := []json.RawMessage{}
	for rows.Next() {
		var b string
		if rows.Scan(&b) == nil {
			out = append(out, json.RawMessage(b))
		}
	}
	respond(w, 200, out)
}
func (s *Store) saveMessage(m Message) error {
	if m.ID == "" {
		m.ID = id()
	}
	m.CreatedAt = now()
	b, err := json.Marshal(m)
	if err != nil {
		return err
	}
	_, err = s.DB.Exec("INSERT INTO messages VALUES(?,NULLIF(?,''),?,?)", m.ID, m.DocumentID, string(b), m.CreatedAt)
	return err
}

func (s *Server) Close() {
	s.piLogins.Range(func(_, value any) bool {
		if login, ok := value.(*piLoginSession); ok && login.cancel != nil {
			login.cancel()
		}
		return true
	})
	s.documentMu.Lock()
	s.documentClosed = true
	var tasks []*documentTask
	for _, group := range s.documentTasks {
		for task := range group {
			task.cancel()
			tasks = append(tasks, task)
		}
	}
	s.documentMu.Unlock()
	s.piWorker.close()
	s.workWorkers.close()
	for _, task := range tasks {
		<-task.done
	}
	s.ocrDownload.close()
}
