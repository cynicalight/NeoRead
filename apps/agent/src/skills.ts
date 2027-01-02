import type { AgentRequest } from "./protocol";
import type { Channel } from "./rpc";

// Only the host can open a file in the workspace sandbox. Pi parses that exact
// snapshot and expands it without reopening a potentially replaced symlink.
export async function loadChatSkills(files: NonNullable<AgentRequest["skillFiles"]>) {
  // As in createState, keep Pi out of the worker startup and translation paths.
  const { loadSkills } = await import("@earendil-works/pi-coding-agent");
  const snapshots = new Map(files.map(({ path, content }) => [path, content]));
  const result = loadSkills({
    cwd: process.cwd(), agentDir: process.cwd(), includeDefaults: false,
    skillPaths: [...snapshots.keys()], skillFiles: snapshots,
  });
  const sources = new Map(files.map((file) => [file.path, file]));
  // Pi tolerates names which cannot be represented by a single command token.
  result.skills = result.skills.filter(({ name }) => /^[\p{L}\p{N}_-]{1,64}$/u.test(name));
  for (const skill of result.skills) {
    if (sources.get(skill.filePath)?.manualOnly) skill.disableModelInvocation = true;
  }
  return result;
}

export async function listChatSkills(files: NonNullable<AgentRequest["skillFiles"]>, channel: Channel) {
  try {
    const { skills, diagnostics } = await loadChatSkills(files);
    const indexes = new Map(files.map((file, index) => [file.path, index]));
    const skillIndexes: number[] = [];
    const summaries = skills.map(({ name, description, filePath }) => {
      const index = indexes.get(filePath);
      if (index === undefined) throw new Error("Missing skill snapshot");
      skillIndexes.push(index);
      return { name, description, source: files[index]?.source };
    });
    channel.send({ type: "complete", skills: summaries, skillIndexes, skipped: diagnostics.length });
  } catch {
    channel.send({ type: "error", code: "skills_unavailable" });
  }
}
