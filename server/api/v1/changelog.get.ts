import changelog from "~~/server/data/changelog.json";
import { requireAuthToken } from "~~/server/utils/requireAuth";

type Platform = "nafyn" | "ios" | "android";

defineRouteMeta({
    openAPI: {
        description: "What changed in Nafyn, newest first: one entry per day, or per period of days when they saw only a few changes (\"December 4-7\", never across two months). Each change says which part of Nafyn it is about: `nafyn` (the server and the web app), `ios` or `android`. English only, written for people, not developers",
        tags: ["settings"],
        operationId: "getChangelog",
        responses: {
            "200": {
                description: "",
                content: {
                    "application/json": {
                        schema: {
                            type: "array",
                            items: {
                                type: "object",
                                required: ["start", "end", "label", "changes"],
                                properties: {
                                    start: { type: "string", description: "First day, YYYY-MM-DD" },
                                    end: { type: "string", description: "Last day, YYYY-MM-DD (the same as `start` for one day)" },
                                    label: { type: "string", description: "The day or period as people read it, e.g. \"December 4-7\"" },
                                    changes: {
                                        type: "array",
                                        items: {
                                            type: "object",
                                            required: ["platform", "text"],
                                            properties: {
                                                platform: { type: "string", enum: ["nafyn", "ios", "android"] },
                                                text: { type: "string" }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    await requireAuthToken(event);
    return [...changelog.entries]
        .sort((a, b) => b.end.localeCompare(a.end))
        .map((entry) => ({
            start: entry.start,
            end: entry.end,
            label: entry.label,
            changes: entry.changes.map((change) => ({ platform: change.platform as Platform, text: change.text }))
        }));
});
