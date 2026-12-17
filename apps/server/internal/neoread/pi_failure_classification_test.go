package neoread

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// The worker reports transport failures without an error code; they must reach
// the user as a network interruption, not as a model configuration problem.
func TestPiWorkerFailureClassification(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "ai-work"), 0700); err != nil {
		t.Fatal(err)
	}
	worker := filepath.Join(root, "fixture.mjs")
	script := `import {createInterface} from 'node:readline';
const lines=createInterface({input:process.stdin});
lines.once('line', line=>{
 const {input}=JSON.parse(line);
 const failure=JSON.parse(process.env.NEOREAD_PI_FAILURE_FIXTURE);
 process.stdout.write(JSON.stringify({version:1,runId:input.runId,type:'error',message:'failed',...failure})+'\n');
 lines.close(); process.stdin.destroy();
});`
	if err := os.WriteFile(worker, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_NODE", node)
	t.Setenv("NEOREAD_AGENT", worker)
	for _, tc := range []struct {
		name, failure string
		kind          ErrorKind
		message       string
	}{
		{"connection reset", `{"errorCode":"","canContinue":true,"diagnostics":{"phase":"request","reasonCode":"fetch_failed","networkCode":"ECONNRESET","upstreamStatus":0}}`, ErrorNetwork, piNetworkMessage},
		{"fetch failed without code", `{"errorCode":"","diagnostics":{"phase":"request","reasonCode":"fetch_failed","networkCode":"none"}}`, ErrorNetwork, piNetworkMessage},
		{"stream cut", `{"errorCode":"","diagnostics":{"phase":"provider_stream","reasonCode":"provider_error","stopReason":"error","providerEvent":"response.output_text.delta","providerStatus":"in_progress","providerErrorCode":"none","upstreamStatus":200}}`, ErrorNetwork, piNetworkMessage},
		{"malformed stream", `{"errorCode":"","diagnostics":{"phase":"provider_stream","reasonCode":"provider_error","stopReason":"error","providerEvent":"none","providerStatus":"none","upstreamStatus":200}}`, ErrorProtocol, "pi 模型调用失败或未正常结束，请检查模型配置后重试"},
		{"chat stream cut after text", `{"errorCode":"","diagnostics":{"phase":"provider_stream","reasonCode":"provider_error","stopReason":"error","providerEvent":"unrecognized","providerStatus":"none","partialOutput":true,"upstreamStatus":200}}`, ErrorNetwork, piNetworkMessage},
		{"provider failed", `{"errorCode":"","diagnostics":{"phase":"provider_stream","reasonCode":"provider_error","stopReason":"error","providerEvent":"response.failed","providerStatus":"failed","upstreamStatus":200}}`, ErrorProtocol, "pi 模型调用失败或未正常结束，请检查模型配置后重试"},
		{"provider error event", `{"errorCode":"","diagnostics":{"phase":"provider_stream","reasonCode":"provider_error","stopReason":"error","providerEvent":"error","providerStatus":"in_progress","providerErrorCode":"model_not_found","upstreamStatus":200}}`, ErrorProtocol, "pi 模型调用失败或未正常结束，请检查模型配置后重试"},
		{"authentication", `{"errorCode":"authentication","diagnostics":{"phase":"request","reasonCode":"http_error","upstreamStatus":401}}`, ErrorAuthentication, "模型授权失效，请检查连接后重试"},
		{"worker network code", `{"errorCode":"network","diagnostics":{"phase":"request","reasonCode":"fetch_failed"}}`, ErrorNetwork, piNetworkMessage},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("NEOREAD_PI_FAILURE_FIXTURE", tc.failure)
			_, err := runPiWorker(t.Context(), root, piRequest{RunID: "run-fixture"}, func(piEvent) error { return nil }, nil)
			if errorKind(err) != tc.kind || err.Error() != tc.message {
				t.Fatalf("got %s %q, want %s %q", errorKind(err), err, tc.kind, tc.message)
			}
		})
	}
}
