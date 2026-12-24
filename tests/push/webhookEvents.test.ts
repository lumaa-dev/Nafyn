import { expect, test } from "bun:test";
import { GLOBAL_WEBHOOK_EVENTS } from "../../server/entity/Notification";

test("instance webhooks hear about a featured track, never about one person's release subscription", () => {
    expect(GLOBAL_WEBHOOK_EVENTS).toContain("featured.created");
    expect(GLOBAL_WEBHOOK_EVENTS).not.toContain("release.out");
});
