import { describe, expect, test } from "bun:test";
import { createPasswordRequest, finishPasswordRequest, forgetPasswordRequests, passwordRequestStatus, pendingPasswordRequest, promptedSession } from "../../server/utils/passwordRequests";

const MINUTE = 60_000;

describe("password requests", () => {
    test("answered once, and only while it is fresh", () => {
        const request = createPasswordRequest("a", "s1", "Safari on iPhone", 0);
        expect(pendingPasswordRequest("a", MINUTE)?.id).toBe(request.id);
        expect(pendingPasswordRequest("b", MINUTE)).toBeNull();
        expect(finishPasswordRequest(request.id, "completed", MINUTE)).toBe(true);
        expect(finishPasswordRequest(request.id, "dismissed", MINUTE)).toBe(false);
        expect(pendingPasswordRequest("a", MINUTE)).toBeNull();
        expect(passwordRequestStatus(request.id, MINUTE)).toBe("completed");

        const late = createPasswordRequest("a", "s1", "Safari on iPhone", 0);
        expect(finishPasswordRequest(late.id, "completed", 10 * MINUTE)).toBe(false);
        expect(passwordRequestStatus(late.id, 10 * MINUTE)).toBe("expired");
    });

    test("a new one replaces the one before it, and none outlives its account", () => {
        const first = createPasswordRequest("c", "s1", "Firefox on Linux", 0);
        const second = createPasswordRequest("c", "s1", "Firefox on Linux", 1);
        expect(passwordRequestStatus(first.id, 2)).toBe("expired");
        expect(pendingPasswordRequest("c", 2)?.id).toBe(second.id);
        forgetPasswordRequests("c");
        expect(pendingPasswordRequest("c", 2)).toBeNull();
    });

    test("the latest-used session is prompted; another one takes over when it stays silent", () => {
        const request = createPasswordRequest("d", "laptop", "Chrome on Windows", MINUTE);
        const phone = { id: "phone", lastSeenAt: MINUTE + 1000 };
        // the laptop's last sign of life is older than the request: it gets a moment before the phone does
        const idle = [{ id: "laptop", lastSeenAt: 0 }, phone];
        expect(promptedSession(request, idle, MINUTE + 5000)).toBe("laptop");
        expect(promptedSession(request, idle, MINUTE + 30_000)).toBe("phone");
        expect(promptedSession(request, [{ id: "laptop", lastSeenAt: MINUTE + 500 }, phone], MINUTE + 30_000)).toBe("laptop");
        // signed out meanwhile
        expect(promptedSession(request, [phone], MINUTE + 5000)).toBe("phone");
        expect(promptedSession(request, [], MINUTE + 5000)).toBeNull();
    });
});
