import { t } from "../i18n";

// Normalize only the names saved by older workspace tools, not current MCP names.
export function workToolName(name: string) {
  switch (name) {
    case "workspace_list": return "ls";
    case "workspace_find": return "find";
    case "workspace_read": return "read";
    case "workspace_write": return "write";
    case "workspace_edit": return "edit";
    default: return name;
  }
}

export function workToolLabel(name: string) {
  switch (workToolName(name)) {
    case "bash": return t("运行命令");
    case "powershell": return t("运行 PowerShell");
    case "read": return t("读取文件");
    case "write": return t("写入文件");
    case "edit": return t("编辑文件");
    case "find": return t("查找文件");
    case "grep": return t("搜索文件内容");
    case "ls": return t("列出目录");
    case "tool_search": return t("查找工具");
    case "codemode": return t("调用组合工具");
  }
}
