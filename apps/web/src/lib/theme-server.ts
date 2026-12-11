import { cookies } from "next/headers";
import {
  parseThemeCookie,
  THEME_COOKIE_NAME,
  type Theme,
} from "./theme";

export async function getServerTheme(): Promise<Theme> {
  const cookieStore = await cookies();
  return parseThemeCookie(cookieStore.get(THEME_COOKIE_NAME)?.value);
}
