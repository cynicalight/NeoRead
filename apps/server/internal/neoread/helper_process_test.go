package neoread

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
)

var piTestNode, piTestNodeErr = exec.LookPath("node")
var buildPiTestWorker func() (string, error)

func TestMain(m *testing.M) {
	if os.Getenv("NEOREAD_CORPUS_TEST_CHILD") == "1" {
		runMissingPageCorpusProcess()
		os.Exit(0)
	}
	if piTestNodeErr == nil {
		// Go-only suites never request a Pi worker and can run without pnpm install.
		// The first test requesting the shared build may have changed its environment.
		baseEnv := os.Environ()
		buildPiTestWorker = sync.OnceValues(func() (string, error) {
			root, err := filepath.Abs("../../../agent")
			if err != nil {
				return "", err
			}
			build := exec.Command(piTestNode, "build.mjs")
			build.Dir = root
			build.Env = baseEnv
			if output, err := build.CombinedOutput(); err != nil {
				return "", fmt.Errorf("build test Pi worker: %w\n%s", err, output)
			}
			return filepath.Join(root, "dist/main.mjs"), nil
		})
		piRuntimePaths = func() (string, string, error) {
			if worker := os.Getenv("NEOREAD_AGENT"); worker != "" {
				return piTestNode, worker, nil
			}
			worker, err := buildPiTestWorker()
			return piTestNode, worker, err
		}
	}
	// New sessions prepare the default workspace; keep it out of the user's Documents.
	documents, err := os.MkdirTemp("", "neoread-documents-")
	if err != nil {
		panic(err)
	}
	if err := os.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", documents); err != nil {
		panic(err)
	}
	code := m.Run()
	os.RemoveAll(documents)
	os.Exit(code)
}
