// ---------------------------------------------------------------------------
// MikroMCP - MCP response formatting
// ---------------------------------------------------------------------------

import type { ToolResult } from "../domain/tools/tool-definition.js";
import { MikroMCPError } from "../domain/errors/error-types.js";
import { redactResult } from "../observability/result-redaction.js";

export interface McpToolResponse {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export function formatToolResult(result: ToolResult): McpToolResponse {
  return {
    content: [{ type: "text", text: result.content }],
    structuredContent: redactResult(result.structuredContent),
    ...(result.isError ? { isError: true } : {}),
  };
}

export function formatError(error: MikroMCPError): McpToolResponse {
  const { suggestedAction, alternativeTools, retryAfterMs } = error.recoverability;
  // Some clients (Claude Code among them) give the model only the text of an error
  // result, so the text must carry what structuredContent does — above all the
  // confirmationToken in details, without which a confirmation can't be completed.
  const details = redactResult(error.details);
  const lines = [`Error [${error.category}]: ${error.message}`];
  if (suggestedAction) lines.push(`Suggested action: ${suggestedAction}`);
  lines.push(`Code: ${error.code}`);
  if (details && Object.keys(details).length > 0) {
    lines.push(`Details: ${JSON.stringify(details)}`);
  }
  if (alternativeTools && alternativeTools.length > 0) {
    lines.push(`Alternative tools: ${alternativeTools.join(", ")}`);
  }
  if (retryAfterMs !== undefined) lines.push(`Retry after: ${retryAfterMs} ms`);

  return {
    content: [{ type: "text", text: lines.join("\n") }],
    structuredContent: redactResult(error.toJSON()),
    isError: true,
  };
}
