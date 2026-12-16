import { ContextAttachment, PromptContentPart } from "./types";
import { t } from "./i18n";

/**
 * Formats a concise label for an attachment chip or message badge.
 */
export function formatAttachmentLabel(
  att: ContextAttachment,
  shortName = false,
): string {
  const name = shortName
    ? (att.filePath.split("/").pop() ?? att.filePath)
    : att.filePath;
  if (att.kind === "image") {
    return name;
  }
  if (att.kind !== "selection") {
    return name;
  }
  if (att.startLine !== undefined && att.endLine !== undefined) {
    return `${name} (L${att.startLine}-${att.endLine})`;
  }
  return t("{0} (selection)", name);
}

/**
 * Formats a prompt string together with attached Obsidian notes, selections,
 * or pasted images into an ACP prompt payload array.
 */
export function buildPromptParts(
  userText: string,
  attachments: ContextAttachment[],
  includeNoteContent: boolean,
): PromptContentPart[] {
  const blocks: string[] = [];
  const imageParts: PromptContentPart[] = [];

  for (const item of attachments) {
    if (item.kind === "image") {
      imageParts.push({
        type: "image",
        data: item.base64Data,
        mimeType: item.mimeType,
      });
    } else if (item.kind === "selection") {
      const lineInfo =
        item.startLine !== undefined && item.endLine !== undefined
          ? t(" (lines {0}-{1})", item.startLine, item.endLine)
          : "";
      blocks.push(
        t("[Selection from `{0}`{1}]\n```markdown\n{2}\n```", item.filePath, lineInfo, item.content),
      );
    } else if (includeNoteContent && item.content.trim().length > 0) {
      blocks.push(
        t("[Active note: `{0}`]\n```markdown\n{1}\n```", item.filePath, item.content),
      );
    } else {
      blocks.push(t("[Active note in Obsidian: `{0}`]", item.filePath));
    }
  }

  const trimmed = userText.trim();
  if (trimmed.length > 0) {
    blocks.push(trimmed);
  } else if (imageParts.length > 0 && blocks.length === 0) {
    blocks.push(t("Analyze the attached image."));
  }

  const result: PromptContentPart[] = [...imageParts];
  if (blocks.length > 0) {
    result.push({ type: "text", text: blocks.join("\n\n") });
  }
  return result;
}
