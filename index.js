import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
function ensureDir(dir) {
    try {
        fs.mkdirSync(dir, { recursive: true });
        return { ok: true };
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("EACCES") || msg.includes("EPERM")) {
            return { ok: false, error: `Permission denied: ${dir}` };
        }
        if (msg.includes("ENOSPC")) {
            return { ok: false, error: `No space left: ${dir}` };
        }
        return { ok: false, error: msg };
    }
}
function generateArtifactFilename() {
    const now = new Date();
    const dateStr = now.toISOString().slice(0, 10);
    const timeStr = now.toISOString().slice(11, 19).replace(/:/g, "-");
    return `${dateStr}-${timeStr}.json`;
}
function computeHash(content) {
    return createHash("sha256").update(content).digest("hex").slice(0, 32);
}
function listArtifacts(artifactsDir, count = 10) {
    const artifacts = [];
    try {
        if (!fs.existsSync(artifactsDir)) {
            return artifacts;
        }
        const entries = fs.readdirSync(artifactsDir, { withFileTypes: true });
        for (const entry of entries) {
            if (!entry.isDirectory() || entry.name.startsWith("."))
                continue;
            const dayDir = path.join(artifactsDir, entry.name);
            try {
                const files = fs.readdirSync(dayDir);
                for (const file of files) {
                    if (!file.endsWith(".json"))
                        continue;
                    const filePath = path.join(dayDir, file);
                    const stat = fs.statSync(filePath);
                    artifacts.push({
                        filename: file,
                        path: filePath,
                        size: stat.size,
                        modified: stat.mtime,
                    });
                }
            }
            catch {
                // Skip inaccessible directories
            }
        }
    }
    catch {
        // Return what we have
    }
    return artifacts
        .sort((a, b) => b.modified.getTime() - a.modified.getTime())
        .slice(0, count);
}
function readArtifactContent(filePath) {
    try {
        const content = fs.readFileSync(filePath, "utf8");
        return JSON.parse(content);
    }
    catch {
        return null;
    }
}
async function runDigester(transcript, scope, chatId, channel, artifactsDir, digesterScript, runId, timestamp, messageCount, logger) {
    const tempDir = path.join(artifactsDir, ".tmp");
    const dirResult = ensureDir(tempDir);
    if (!dirResult.ok) {
        return { success: false, error: `Failed to create temp dir: ${dirResult.error}` };
    }
    const tempFile = path.join(tempDir, `transcript-${Date.now()}.json`);
    try {
        fs.writeFileSync(tempFile, JSON.stringify(transcript), "utf8");
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { success: false, error: `Failed to write temp transcript: ${msg}` };
    }
    const dateStr = new Date(timestamp).toISOString().slice(0, 10);
    const outDir = path.join(artifactsDir, dateStr);
    const outDirResult = ensureDir(outDir);
    if (!outDirResult.ok) {
        return { success: false, error: `Failed to create output dir: ${outDirResult.error}` };
    }
    const outFile = path.join(outDir, generateArtifactFilename());
    const args = [
        digesterScript,
        "--transcript", tempFile,
        "--scope", scope,
        "--out", outFile,
    ];
    if (chatId)
        args.push("--chat-id", chatId);
    if (channel)
        args.push("--channel", channel);
    if (!fs.existsSync(digesterScript)) {
        return { success: false, error: `Digester script not found: ${digesterScript}` };
    }
    try {
        const proc = spawn("python3", args, {
            detached: true,
            stdio: "ignore",
            cwd: path.dirname(digesterScript),
        });
        proc.unref();
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { success: false, error: `Failed to spawn digester: ${msg}` };
    }
    setTimeout(() => {
        try {
            fs.unlinkSync(tempFile);
        }
        catch {
            // Ignore cleanup errors
        }
    }, 5000);
    if (logger.info) {
        logger.info(`reflective-sidecar: spawned digester (runId=${runId}, turns=${messageCount}) → ${outFile}`);
    }
    return { success: true, outputPath: outFile };
}
export default definePluginEntry({
    id: "reflective-sidecar",
    name: "Reflective Sidecar",
    description: "Generates sidecar-delta artifacts after each turn by running the digester asynchronously",
    configSchema: {
        jsonSchema: {
            type: "object",
            properties: {
                artifactsDir: { type: "string" },
                digesterScript: { type: "string" },
                enabled: { type: "boolean" },
            },
        },
    },
    register(api) {
        const pluginConfig = (api.pluginConfig ?? {});
        const enabled = pluginConfig.enabled !== false;
        const artifactsDir = pluginConfig.artifactsDir
            ? api.resolvePath(pluginConfig.artifactsDir)
            : path.join(process.env.HOME || "", ".openclaw/workspace/projects/reflective-sidecar/artifacts");
        const digesterScript = pluginConfig.digesterScript
            ? api.resolvePath(pluginConfig.digesterScript)
            : path.join(process.env.HOME || "", ".openclaw/workspace/scripts/sidecar_digest.py");
        const recentDigests = new Map();
        const RECENT_WINDOW_MS = 60 * 1000;
        const CLEANUP_INTERVAL_MS = 60 * 1000;
        const STALE_THRESHOLD_MS = 5 * 60 * 1000;
        let cleanupTimer;
        function cleanStaleEntries(now) {
            for (const [key, ts] of recentDigests.entries()) {
                if (now - ts > STALE_THRESHOLD_MS) {
                    recentDigests.delete(key);
                }
            }
        }
        if (enabled) {
            cleanupTimer = setInterval(() => {
                cleanStaleEntries(Date.now());
            }, CLEANUP_INTERVAL_MS);
        }
        api.registerCommand({
            name: "sidecar-artifacts",
            description: "List recent reflective sidecar artifacts",
            acceptsArgs: false,
            handler: async () => {
                const artifacts = listArtifacts(artifactsDir, 20);
                if (artifacts.length === 0) {
                    return { text: "No artifacts found." };
                }
                const lines = artifacts.map((a) => `• ${a.filename} (${a.size} bytes, ${a.modified.toISOString()})`);
                return { text: `Recent artifacts (${artifacts.length}):\n${lines.join("\n")}` };
            },
        });
        api.registerCommand({
            name: "sidecar-read",
            description: "Read a specific artifact by filename",
            acceptsArgs: true,
            handler: async (ctx) => {
                const args = ctx.args?.trim();
                if (!args) {
                    return { text: "Usage: /sidecar-read <filename>\nExample: /sidecar-read 2026-03-31-08-30-00.json" };
                }
                const artifacts = listArtifacts(artifactsDir, 1000);
                const artifact = artifacts.find((a) => a.filename === args || a.filename === args.replace(/^\//, ""));
                if (!artifact) {
                    return { text: `Artifact not found: ${args}\nUse /sidecar-artifacts to list available files.` };
                }
                const content = readArtifactContent(artifact.path);
                if (!content) {
                    return { text: `Failed to read artifact: ${args}` };
                }
                const preview = JSON.stringify(content, null, 2).slice(0, 2000);
                const truncated = preview.length >= 2000 ? preview.slice(0, 2000) + "\n... (truncated)" : preview;
                return { text: `Artifact: ${artifact.filename}\n\n${truncated}` };
            },
        });
        api.registerTool((ctx) => ({
            name: "sidecar_list_artifacts",
            label: "Sidecar List Artifacts",
            description: "List recent reflective sidecar artifacts",
            parameters: {
                type: "object",
                properties: {
                    count: { type: "number", description: "Number of artifacts to list (default: 10)" },
                },
            },
            execute: async (toolCallId, params) => {
                const artifacts = listArtifacts(artifactsDir, params.count || 10);
                return {
                    content: [{ type: "text", text: JSON.stringify(artifacts, null, 2) }],
                    details: artifacts,
                };
            },
        }));
        api.registerTool((ctx) => ({
            name: "sidecar_read_artifact",
            label: "Sidecar Read Artifact",
            description: "Read a specific artifact file by name",
            parameters: {
                type: "object",
                properties: {
                    filename: { type: "string", description: "Name of the artifact file to read" },
                },
                required: ["filename"],
            },
            execute: async (toolCallId, params) => {
                const artifacts = listArtifacts(artifactsDir, 1000);
                const artifact = artifacts.find((a) => a.filename === params.filename);
                if (!artifact) {
                    return {
                        content: [{ type: "text", text: `Artifact not found: ${params.filename}` }],
                        isError: true,
                        details: { error: "not found" },
                    };
                }
                const content = readArtifactContent(artifact.path);
                return {
                    content: [
                        {
                            type: "text",
                            text: content ? JSON.stringify(content, null, 2) : "Failed to parse artifact",
                        },
                    ],
                    details: content ?? { error: "parse failed" },
                };
            },
        }));
        if (!enabled) {
            api.logger.info("reflective-sidecar: disabled via config");
            return;
        }
        let messageCount = 0;
        api.on("message_sent", async (event, ctx) => {
            const sessionKey = ctx.sessionKey || "main";
            const chatId = ctx.chatId;
            const channel = ctx.channelId;
            const runId = ctx.runId || `run-${Date.now()}`;
            const timestamp = Date.now();
            messageCount++;
            const transcript = [
                {
                    role: "assistant",
                    text: event.content,
                },
            ];
            const contentHash = computeHash(event.content);
            const now = Date.now();
            const lastSeen = recentDigests.get(contentHash);
            if (lastSeen && now - lastSeen < RECENT_WINDOW_MS) {
                return;
            }
            recentDigests.set(contentHash, now);
            cleanStaleEntries(now);
            const result = await runDigester(transcript, sessionKey, chatId, channel, artifactsDir, digesterScript, runId, timestamp, messageCount, api.logger);
            if (!result.success) {
                api.logger.warn(`reflective-sidecar: digester failed: ${result.error}`);
            }
        });
        api.logger.info(`reflective-sidecar: registered (artifactsDir=${artifactsDir}, digesterScript=${digesterScript})`);
    },
});
