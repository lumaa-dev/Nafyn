import { expect, test } from "bun:test";
import { emitDownloadProgress, onDownloadProgress } from "../../server/utils/downloadEvents";

test("download progress reaches who listens and nobody after", () => {
    const seen: string[] = [];
    const off = onDownloadProgress("r1", (event) => seen.push(event.stage));
    emitDownloadProgress({ requestId: "r1", stage: "downloading" });
    off();
    emitDownloadProgress({ requestId: "r1", stage: "downloading" });
    expect(seen).toEqual(["downloading"]);
});
