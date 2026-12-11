import { useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  SlidersHorizontal,
} from "lucide-react";
import { openExternalLink } from "./reading-links";
import {
  isSafeHttpUrl,
  type FrontmatterEntry,
  type FrontmatterScalar,
  type FrontmatterValue,
} from "./obsidian-note";

const PILL_KEYS = new Set([
  "tags",
  "topics",
  "aliases",
  "projects",
  "keywords",
]);
const COMPACT_LIMIT = 6;

function renderScalar(value: FrontmatterScalar, asTag = false) {
  if (value === null || value === "") {
    return <span className="obsidian-prop-empty">未填写</span>;
  }
  if (typeof value === "boolean") {
    return (
      <span
        className="obsidian-prop-bool"
        data-checked={value ? "true" : "false"}
      >
        <span className="obsidian-prop-checkbox" aria-hidden="true">
          {value && <Check className="size-3" />}
        </span>
        <span>{value ? "true" : "false"}</span>
      </span>
    );
  }
  if (typeof value === "string" && isSafeHttpUrl(value)) {
    return (
      <a
        className="obsidian-prop-link"
        href={value}
        target="_blank"
        rel="noopener noreferrer"
        title={value}
        onClick={(event) => {
          event.preventDefault();
          openExternalLink(value);
        }}
      >
        <span className="obsidian-prop-link-text">{value}</span>
        <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
      </a>
    );
  }
  const text = String(value);
  if (asTag) {
    return <span className="obsidian-prop-pill">{text}</span>;
  }
  return <span className="obsidian-prop-text">{text}</span>;
}

function renderValue(key: string, value: FrontmatterValue) {
  const lowerKey = key.toLowerCase();
  const isPillKey = PILL_KEYS.has(lowerKey);
  if (Array.isArray(value)) {
    const items = value.filter((item) => item !== null && item !== "");
    if (items.length === 0) {
      return <span className="obsidian-prop-empty">未填写</span>;
    }
    return (
      <span className="obsidian-prop-pills">
        {items.map((item, idx) => {
          const text = String(item);
          if (typeof item === "string" && isSafeHttpUrl(item)) {
            return (
              <span key={`${idx}-${text}`}>{renderScalar(item, false)}</span>
            );
          }
          return (
            <span
              key={`${idx}-${text}`}
              className="obsidian-prop-pill"
              data-kind={lowerKey === "tags" ? "tag" : undefined}
            >
              {lowerKey === "tags" && !text.startsWith("#") ? `#${text}` : text}
            </span>
          );
        })}
      </span>
    );
  }
  if (isPillKey && typeof value === "string" && value.trim()) {
    return (
      <span className="obsidian-prop-pills">
        <span
          className="obsidian-prop-pill"
          data-kind={lowerKey === "tags" ? "tag" : undefined}
        >
          {lowerKey === "tags" && !value.startsWith("#") ? `#${value}` : value}
        </span>
      </span>
    );
  }
  return renderScalar(value);
}

export function ObsidianFrontmatterCard({
  entries,
}: {
  entries: FrontmatterEntry[];
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [showAll, setShowAll] = useState(entries.length <= COMPACT_LIMIT);

  if (entries.length === 0) return null;

  const hasOverflow = entries.length > COMPACT_LIMIT;
  const visibleEntries =
    hasOverflow && !showAll ? entries.slice(0, COMPACT_LIMIT) : entries;

  return (
    <section className="obsidian-frontmatter" aria-label="笔记属性">
      <button
        type="button"
        className="obsidian-frontmatter-header"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((prev) => !prev)}
      >
        <span className="obsidian-frontmatter-title">
          {collapsed ? (
            <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
          <span>笔记属性</span>
        </span>
        <span className="obsidian-frontmatter-count">{entries.length} 项</span>
      </button>

      {!collapsed && (
        <div className="obsidian-frontmatter-body">
          <dl className="obsidian-frontmatter-list">
            {visibleEntries.map((entry) => (
              <div className="obsidian-frontmatter-row" key={entry.key}>
                <dt className="obsidian-frontmatter-key" title={entry.key}>
                  {entry.key}
                </dt>
                <dd className="obsidian-frontmatter-value">
                  {renderValue(entry.key, entry.value)}
                </dd>
              </div>
            ))}
          </dl>
          {hasOverflow && (
            <button
              type="button"
              className="obsidian-frontmatter-more"
              onClick={() => setShowAll((prev) => !prev)}
            >
              {showAll
                ? "收起部分属性"
                : `展开其余 ${entries.length - COMPACT_LIMIT} 项属性`}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
