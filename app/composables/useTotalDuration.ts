import { totalDuration } from "~/utils/format";

/** The length of a whole playlist or album in the person's language: "1 hr 23 min 45 sec". */
export function useTotalDuration() {
  const { locale } = useI18n();
  return (seconds: number) => totalDuration(seconds, locale.value);
}
