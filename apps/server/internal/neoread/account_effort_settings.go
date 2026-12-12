package neoread

import (
	"errors"
	"maps"
)

// AccountEfforts stores only user-supplied rows. The opaque connection ID
// binds edits to one active login; SDK paths and credentials stay private.
type AccountEfforts struct {
	ConnectionID string              `json:"connectionId"`
	Models       map[string][]string `json:"models,omitempty"`
}

func (entry AccountEfforts) modelSettings() APIModelSettingsMap {
	settings := make(APIModelSettingsMap, len(entry.Models))
	for model, levels := range entry.Models {
		settings[model] = APIModelSettings{ManualEfforts: levels}
	}
	return settings
}

func (c AIConfig) bindAccountEfforts() AIConfig {
	active := make(map[string]AccountEfforts, len(c.piConnections))
	for provider, conn := range c.piConnections {
		id := configPrint(c, provider)
		entry := c.AccountEfforts[provider]
		if entry.ConnectionID != id {
			entry = AccountEfforts{ConnectionID: id}
		}
		active[provider] = entry
		settings := entry.modelSettings()
		conn.ModelSettings = &settings
		c.piConnections[provider] = conn
	}
	c.AccountEfforts = active
	return c
}
func (c *AIConfig) mergeAccountEfforts(old AIConfig) error {
	merged := maps.Clone(old.AccountEfforts)
	for provider, entry := range c.AccountEfforts {
		current, ok := old.AccountEfforts[provider]
		if !ok || entry.ConnectionID != current.ConnectionID {
			return errors.New("账号连接已改变，请重新打开设置")
		}
		settings := entry.modelSettings()
		if err := (APIConnection{ModelSettings: &settings}).validateModelSettings(); err != nil {
			return err
		}
		merged[provider] = entry
	}
	c.AccountEfforts = merged
	*c = c.bindAccountEfforts()
	return nil
}
