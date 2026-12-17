package diagnostics

import (
	"regexp"
	"strings"
)

// Match the renderer exporter's protocol vocabulary. A length or character
// check alone would still admit a private hostname or an arbitrary identifier.
var eventShape = regexp.MustCompile(`^(response\.|message_|content_block_)[a-z._]+$`)

func SafeProviderEvent(name string) string {
	if name == "none" || name == "" {
		return "none"
	}
	const words = " response message content block start stop delta done added completed failed incomplete created in progress queued cancelled error output item text part reasoning summary encrypted annotation function call arguments refusal safety moderation policy filter check blocked warning notice update metadata status usage limit rate custom tool input search file web code interpreter image generation partial audio transcript new future event unknown experimental extension ping keep alive heartbeat server processing analysis classification guardrail triggered violation result results redacted sensitive restricted token tokens count context window compaction applied "
	if len(name) > 64 || !eventShape.MatchString(name) {
		return "unrecognized"
	}
	for _, group := range strings.Split(name, ".") {
		for _, word := range strings.Split(group, "_") {
			if word == "" || !strings.Contains(words, " "+word+" ") {
				return "unrecognized"
			}
		}
	}
	return name
}
