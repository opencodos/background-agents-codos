import app from "./app";
import { consumeSlackCompletions } from "./completion/consumer";

export { EscalationLockDO } from "./escalations/lock";

export default {
  fetch: app.fetch,
  queue: consumeSlackCompletions,
};

export { SessionCardDO } from "./card/card-do";
