import app from "../server/index.js";

export default function handler(req, res) {
  const requestUrl = new URL(req.url || "/", "http://localhost");
  const apiPath = requestUrl.searchParams.get("__careloop_path");

  if (apiPath) {
    requestUrl.searchParams.delete("__careloop_path");
    const remainingQuery = requestUrl.searchParams.toString();
    req.url = `/api/${apiPath}${remainingQuery ? `?${remainingQuery}` : ""}`;
  }

  return app(req, res);
}
