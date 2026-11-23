import type { AppType } from "@caw/server";
import { hc } from "hono/client";

export const client = hc<AppType>("/");
