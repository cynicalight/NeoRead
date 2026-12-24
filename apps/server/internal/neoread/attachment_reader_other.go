//go:build !windows

package neoread

import "os"

func openAttachmentReader(root *os.Root, name string) (*os.File, error) {
	file, _, err := openWorkspaceArtifactPath(root, name)
	return file, err
}
