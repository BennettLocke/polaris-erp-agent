export function safeReturnTo(path: string | null) {
  if (!path?.startsWith("/admin/")) return "/admin";
  try {
    const decoded = decodeURIComponent(path);
    if (
      /[\\\u0000-\u001f\u007f]|\/\/|(?:https?|javascript|data):|%[0-9a-f]{2}|(?:^|\/)\.{1,2}(?:\/|$)/i.test(
        decoded,
      )
    )
      return "/admin";
    const url = new URL(path, "https://admin.invalid");
    if (!url.pathname.startsWith("/admin/") || url.pathname.startsWith("/admin/login")) return "/admin";
    return url.pathname + url.search + url.hash;
  } catch {
    return "/admin";
  }
}

export function loginPath() {
  const path = safeReturnTo(location.pathname + location.search + location.hash);
  return path === "/admin" ? "/admin/login" : "/admin/login?returnTo=" + encodeURIComponent(path);
}

export function resumePath() {
  return safeReturnTo(new URLSearchParams(location.search).get("returnTo"));
}
