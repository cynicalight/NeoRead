package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
)

type agentToolGroup string

const (
	toolGroupReading          agentToolGroup = "reading"
	toolGroupUserDataRead     agentToolGroup = "user_data_read"
	toolGroupProposal         agentToolGroup = "proposal"
	toolGroupLibraryDiscovery agentToolGroup = "library_discovery"
	toolGroupWeb              agentToolGroup = "web"
)

// Keep the field order and JSON names stable for capability probes.
type documentToolDefinition struct {
	Name, Description string
	Schema            json.RawMessage
}

type agentToolContext struct {
	callID        string
	chat          *chatInput
	document      *documentAgent
	allowDocument func(string) bool // nil restricts tools to the current document
}

type agentToolSpec struct {
	Name               string
	Description        string
	Schema             json.RawMessage
	Group              agentToolGroup
	SupportsDocumentID bool
	SideEffectFree     bool
	requiresVision     bool
	execute            func(context.Context, agentToolContext, json.RawMessage) (json.RawMessage, error)
}

// Registration order is the provider-visible order, including when several
// groups are selected. Never enumerate a map to build the prompt prefix.
type agentToolRegistry []agentToolSpec

var chatTools = slices.Concat(readingTools, userDataReadTools, proposalTools, libraryDiscoveryTools, webTools)
var errUnknownAgentTool = errors.New("unknown agent tool")

func (r agentToolRegistry) selectTools(vision bool, groups ...agentToolGroup) agentToolRegistry {
	var selected agentToolRegistry
	for _, tool := range r {
		if (!tool.requiresVision || vision) && slices.Contains(groups, tool.Group) {
			selected = append(selected, tool)
		}
	}
	return selected
}

func (r agentToolRegistry) lookup(name string) (agentToolSpec, bool) {
	for _, tool := range r {
		if tool.Name == name {
			return tool, true
		}
	}
	return agentToolSpec{}, false
}

func (r agentToolRegistry) dispatch(ctx context.Context, resources agentToolContext, name string, args json.RawMessage) (json.RawMessage, error) {
	tool, ok := r.lookup(name)
	if !ok {
		return nil, errUnknownAgentTool
	}
	return tool.execute(ctx, resources, args)
}

func (r agentToolRegistry) definitions() []documentToolDefinition {
	definitions := make([]documentToolDefinition, 0, len(r))
	for _, tool := range r {
		definitions = append(definitions, documentToolDefinition{tool.Name, tool.Description, tool.Schema})
	}
	return definitions
}
