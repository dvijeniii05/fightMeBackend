import { getAppVersionConfig } from "../constants/appVersion";

export const getAppVersionRoute = async (req: Request): Promise<Response> => {
  if (req.method !== "GET") {
    return new Response(null, { status: 405, headers: { Allow: "GET" } });
  }

  try {
    return Response.json(getAppVersionConfig(), {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("Failed to load app version config", error);
    return Response.json(
      { code: "APP_VERSION_FAILED", message: "Could not load app version." },
      { status: 500 },
    );
  }
};
