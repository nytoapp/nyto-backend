import http from "http";
import { createApp } from "./app";
import { env } from "./config/env";
import { attachChatSocket } from "./realtime/chatSocket";
import { refreshExploreDemo } from "./lib/demo/exploreDemo";
import { prisma } from "./lib/prisma";

const app = createApp();
const server = http.createServer(app);
attachChatSocket(server);

server.listen(env.PORT, () => {
  console.log(`NYTO API listening on http://localhost:${env.PORT}`);
  console.log(
    `Table chat grace: ${env.TABLE_CHAT_GRACE_PERIOD_HOURS}h after ${env.TABLE_EVENT_DURATION_HOURS}h event`,
  );
});

if (env.DEMO_CONTENT) {
  const DEMO_REFRESH_MS = 3 * 60 * 60 * 1000;
  const refresh = () =>
    refreshExploreDemo(prisma).catch((err) => console.error("Demo content refresh failed", err));
  void refresh();
  setInterval(refresh, DEMO_REFRESH_MS).unref();
}
