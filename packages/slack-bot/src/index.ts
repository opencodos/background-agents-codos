import app from "./app";
import { consumeSlackCompletions } from "./completion/consumer";

export { EscalationLockDO } from "./escalations/lock";
export { SessionCardDO } from "./retired-session-card";

export default {
  fetch: app.fetch,
  queue: consumeSlackCompletions,
};
