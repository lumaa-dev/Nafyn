// what the /api/v1/user/discord routes share
import { getDiscordAccount } from "../core/discordPresence";
import { isHistoryEnabled } from "../core/insightsSettings";
import { getUnitySettings } from "../core/unitySettings";
import { discordApp, type DiscordDisplay } from "./discordApi";

/** purpose of the token that is OAuth2's `state` (utils/jwt.ts) */
export const DISCORD_OAUTH = "discord-oauth";
/** in front of that token when an app started it: Discord's redirect page (app/pages/discord.vue) then hands over to the app */
export const DISCORD_APP_STATE_PREFIX = "app.";

export interface DiscordConnection {
    available: boolean,
    historyEnabled: boolean,
    unityEnabled: boolean,
    username: string | null,
    display: DiscordDisplay
}

export async function discordConnection(userId: string): Promise<DiscordConnection> {
    const [account, historyEnabled, unity] = await Promise.all([getDiscordAccount(userId), isHistoryEnabled(userId), getUnitySettings(userId)]);
    return {
        available: discordApp() !== null,
        historyEnabled,
        unityEnabled: process.env.NAFYN_UNITY_ENABLED !== "false" && unity.enabled,
        username: account?.username ?? null,
        display: account?.display ?? "track"
    };
}

/** Connecting needs a Discord app on the instance and the caller's listening history: throws what is missing. */
export async function requireDiscordAvailable(userId: string): Promise<void> {
    if (!discordApp()) throw createError({ statusCode: 503, statusMessage: "Discord isn't set up on this server" });
    if (!await isHistoryEnabled(userId)) throw createError({ statusCode: 403, statusMessage: "Turn on your listening history first" });
}
