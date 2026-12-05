package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"maps"
	"slices"
	"strconv"
	"strings"
)

const filterPapersSchema = `{"type":"object","additionalProperties":false,"properties":{
 "tags":` + stringListSchema + `,"tagMatch":{"type":"string","enum":["all","any"],"default":"all"},
 "folders":` + stringListSchema + `,"includeSubfolders":{"type":"boolean","default":true},
 "smartCategory":{"type":"string","description":"Saved category ID or name; matches all of its tags."},
 "readingStatus":{"type":"string","enum":["unread","reading","done"]},"favorite":{"type":"boolean"},
 "yearFrom":{"type":"integer"},"yearTo":{"type":"integer"},"venue":{"type":"string"},"author":{"type":"string"},
 "query":{"type":"string","description":"Substring of title, translated title, author, venue, remark or abstract."},
 "limit":{"type":"integer","default":50,"minimum":1,"maximum":200}}}`

var libraryDiscoveryTools = agentToolRegistry{
	readOnlyTool(toolGroupLibraryDiscovery, "list_library_taxonomy", "查看书库分类与标签", "List folder, smart category, tag and reading-status counts across the paper library. Folder counts include descendants.", `{"type":"object","properties":{},"additionalProperties":false}`, listLibraryTaxonomy),
	readOnlyTool(toolGroupLibraryDiscovery, "filter_papers", "按条件筛选论文", "Filter live papers within this chat's scope by metadata. Use the returned documentIds for reading and proposals.", filterPapersSchema, filterPapers),
}

type librarySmartCategory struct {
	ID    string   `json:"id"`
	Name  string   `json:"name"`
	Tags  []string `json:"tags"`
	Count int      `json:"count"`
}

type discoveryPreferences struct {
	Categories      []string               `json:"categories"`
	SmartCategories []librarySmartCategory `json:"smartCategories"`
}

func readDiscoveryPreferences(ctx context.Context, db proposalQuery) (discoveryPreferences, error) {
	var p discoveryPreferences
	var raw string
	err := db.QueryRowContext(ctx, `SELECT coalesce((SELECT value->'$.papers' FROM settings WHERE key='preferences:library'),'{}')`).Scan(&raw)
	if err == nil {
		err = json.Unmarshal([]byte(raw), &p)
	}
	if p.SmartCategories == nil {
		p.SmartCategories = []librarySmartCategory{}
	}
	for i := range p.SmartCategories {
		p.SmartCategories[i].Count = 0
	}
	return p, err
}

// Keep the display spelling, as normalizeTags does. Count a paper once per
// label, including a parent folder reached through several children.
type libraryLabelCount struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

type libraryLabelCounts map[string]*libraryLabelCount

func (counts libraryLabelCounts) add(labels []string, folders bool, increment int) {
	seen := map[string]bool{}
	for _, label := range labels {
		for path := strings.TrimSpace(label); path != ""; {
			key := strings.ToLower(path)
			if seen[key] {
				break
			}
			seen[key] = true
			if counts[key] == nil {
				counts[key] = &libraryLabelCount{Name: path}
			}
			counts[key].Count += increment
			at := strings.LastIndexByte(path, '/')
			if !folders || at < 0 {
				break
			}
			path = path[:at]
		}
	}
}

func matchLibraryTags(tags, wanted []string, anyTag bool) bool {
	has := func(tag string) bool {
		key := strings.ToLower(strings.TrimSpace(tag))
		return slices.ContainsFunc(tags, func(v string) bool { return strings.ToLower(strings.TrimSpace(v)) == key })
	}
	if anyTag && len(wanted) > 0 {
		return slices.ContainsFunc(wanted, has)
	}
	for _, tag := range wanted {
		if !has(tag) {
			return false
		}
	}
	return true
}

func inLibraryFolder(paths []string, folder string, includeSubfolders bool) bool {
	key := strings.ToLower(strings.TrimSpace(folder))
	return slices.ContainsFunc(paths, func(path string) bool {
		path = strings.ToLower(path)
		return key == path || includeSubfolders && strings.HasPrefix(path, key+"/")
	})
}

func listLibraryTaxonomy(ctx context.Context, t agentToolContext, args json.RawMessage) (map[string]any, error) {
	if t.chat.Library == nil {
		return nil, errUserDataDocument
	}
	if strictToolArguments(args, &struct{}{}) != nil {
		return nil, errUserDataArguments
	}
	tx, err := t.chat.server.Store.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	prefs, err := readDiscoveryPreferences(ctx, tx)
	if err != nil {
		return nil, err
	}
	folders, tags := libraryLabelCounts{}, libraryLabelCounts{}
	folders.add(prefs.Categories, true, 0)
	statusCounts := map[string]int{"unread": 0, "reading": 0, "done": 0}
	rows, err := tx.QueryContext(ctx, "SELECT d.folders,d.tags,d.reading_status FROM documents d WHERE "+liveLibraryPapers+libraryMetadataOrder)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	total := 0
	for rows.Next() {
		var rawFolders, rawTags []byte
		var paperFolders, paperTags []string
		var status string
		if err := rows.Scan(&rawFolders, &rawTags, &status); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(rawFolders, &paperFolders); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(rawTags, &paperTags); err != nil {
			return nil, err
		}
		folders.add(paperFolders, true, 1)
		tags.add(paperTags, false, 1)
		for i, smart := range prefs.SmartCategories {
			if len(smart.Tags) > 0 && matchLibraryTags(paperTags, smart.Tags, false) {
				prefs.SmartCategories[i].Count++
			}
		}
		total++
		statusCounts[status]++
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	folderList := make([]map[string]any, 0, len(folders))
	for _, key := range slices.Sorted(maps.Keys(folders)) {
		f := folders[key]
		folderList = append(folderList, map[string]any{"path": f.Name, "count": f.Count})
	}
	tagList := make([]*libraryLabelCount, 0, len(tags))
	for _, key := range slices.Sorted(maps.Keys(tags)) {
		tagList = append(tagList, tags[key])
	}
	return map[string]any{"folders": folderList, "smartCategories": prefs.SmartCategories, "tags": tagList, "totalPapers": total, "readingStatusCounts": statusCounts}, nil
}

type paperFilter struct {
	Tags              []string `json:"tags"`
	TagMatch          string   `json:"tagMatch"`
	Folders           []string `json:"folders"`
	IncludeSubfolders bool     `json:"includeSubfolders"`
	SmartCategory     string   `json:"smartCategory"`
	ReadingStatus     *string  `json:"readingStatus"`
	Favorite          *bool    `json:"favorite"`
	YearFrom          *int     `json:"yearFrom"`
	YearTo            *int     `json:"yearTo"`
	Venue             string   `json:"venue"`
	Author            string   `json:"author"`
	Query             string   `json:"query"`
	Limit             int      `json:"limit"`
}

type filteredPaper struct {
	libraryPaperMetadata
	Favorite bool   `json:"favorite"`
	Abstract string `json:"abstract"`
}

func (q paperFilter) matches(p filteredPaper) bool {
	if q.ReadingStatus != nil && *q.ReadingStatus != p.ReadingStatus || q.Favorite != nil && *q.Favorite != p.Favorite {
		return false
	}
	if q.YearFrom != nil || q.YearTo != nil {
		year, err := strconv.Atoi(p.Year)
		if err != nil || q.YearFrom != nil && year < *q.YearFrom || q.YearTo != nil && year > *q.YearTo {
			return false
		}
	}
	if !matchLibraryTags(p.Tags, q.Tags, q.TagMatch == "any") {
		return false
	}
	if len(q.Folders) > 0 && !slices.ContainsFunc(q.Folders, func(folder string) bool {
		return inLibraryFolder(p.Folders, folder, q.IncludeSubfolders)
	}) {
		return false
	}
	contains := func(value, term string) bool { return term == "" || strings.Contains(strings.ToLower(value), term) }
	if !contains(p.Venue, q.Venue) || !contains(p.Author, q.Author) {
		return false
	}
	return q.Query == "" || slices.ContainsFunc([]string{p.Title, p.TranslatedTitle, p.Author, p.Venue, p.Remark, p.Abstract}, func(v string) bool { return contains(v, q.Query) })
}

// An ID is authoritative. A missing or ambiguous display name must never
// broaden the filter to the entire library.
func (p discoveryPreferences) smartTags(key string) ([]string, bool) {
	var match *librarySmartCategory
	var ambiguous bool
	for i, smart := range p.SmartCategories {
		if smart.ID == key {
			return smart.Tags, false
		}
		if strings.EqualFold(smart.Name, key) {
			ambiguous = match != nil
			match = &p.SmartCategories[i]
		}
	}
	if match == nil {
		return nil, false
	}
	return match.Tags, ambiguous
}

func filterPapers(ctx context.Context, t agentToolContext, args json.RawMessage) (map[string]any, error) {
	l := t.chat.Library
	if l == nil {
		return nil, errUserDataDocument
	}
	q := paperFilter{TagMatch: "all", IncludeSubfolders: true, Limit: 50}
	if len(args) > toolArgumentMaxBytes("filter_papers") || decodeProposalArgs(args, &q) != nil || q.Limit < 1 || q.Limit > 200 ||
		(q.TagMatch != "all" && q.TagMatch != "any") || (q.ReadingStatus != nil && !validReadingStatus(*q.ReadingStatus)) ||
		(q.YearFrom != nil && q.YearTo != nil && *q.YearFrom > *q.YearTo) {
		return nil, errUserDataArguments
	}
	q.Author = strings.ToLower(strings.TrimSpace(q.Author))
	q.Venue = strings.ToLower(strings.TrimSpace(q.Venue))
	q.Query = strings.ToLower(strings.TrimSpace(q.Query))
	tx, err := t.chat.server.Store.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	items := []filteredPaper{}
	var smartTags []string
	if q.SmartCategory != "" {
		prefs, err := readDiscoveryPreferences(ctx, tx)
		if err != nil {
			return nil, err
		}
		var ambiguous bool
		smartTags, ambiguous = prefs.smartTags(q.SmartCategory)
		if ambiguous {
			return map[string]any{"error": "ambiguous_smart_category", "message": "Use list_library_taxonomy to choose a smart category ID."}, nil
		}
		if len(smartTags) == 0 {
			return map[string]any{"total": 0, "truncated": false, "items": items}, nil
		}
	}
	query := "SELECT " + libraryMetadataColumns + ",d.favorite,coalesce(d.metadata->>'$.abstract','')" + libraryMetadataFrom
	// The catalog fixes membership for this turn, including mentions. Read
	// live metadata inside that set so every returned ID is available to
	// the reading and proposal tools, even when an import races the turn.
	query += " AND d.id IN (SELECT value FROM json_each(?))"
	rows, err := tx.QueryContext(ctx, query+libraryMetadataOrder, overviewVersion, jsonText(slices.Collect(maps.Keys(l.byID))))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	total := 0
	for rows.Next() {
		var p filteredPaper
		if err := p.scan(rows, &p.Favorite, &p.Abstract); err != nil {
			return nil, err
		}
		if q.matches(p) && matchLibraryTags(p.Tags, smartTags, false) {
			total++
			if len(items) < q.Limit {
				p.Abstract = documentExcerpt(p.Abstract, 1200)
				items = append(items, p)
			}
		}
	}
	return map[string]any{"total": total, "truncated": total > len(items), "items": items}, rows.Err()
}
