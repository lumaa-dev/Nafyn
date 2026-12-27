export function formatBytes(bytes: number): string {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex++;
    }
    return `${value.toFixed(1)} ${units[unitIndex]}`;
}

export function formatDuration(seconds: number): string {
    const minutes = Math.floor(seconds / 60);
    const rest = Math.floor(seconds % 60);
    return `${minutes}:${rest.toString().padStart(2, "0")}`;
}


/** Hours, minutes and seconds of something long (a playlist, an album), leaving out the parts that are zero. */
export function totalDuration(seconds: number, locale: string): string {
    const whole = Math.max(0, Math.round(seconds));
    const parts: [number, "hour" | "minute" | "second"][] = [
        [Math.floor(whole / 3600), "hour"],
        [Math.floor((whole % 3600) / 60), "minute"],
        [whole % 60, "second"]
    ];
    const shown = parts.filter(([value]) => value > 0);
    return (shown.length > 0 ? shown : [parts[2]!])
        .map(([value, unit]) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(value))
        .join(" ");
}
