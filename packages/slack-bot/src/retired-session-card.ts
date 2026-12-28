/**
 * The session card is gone, but its class stays deployed so that rolling back
 * needs no Durable Object migration. Retire it with a `deleted_classes`
 * migration, which also deletes the stored cards.
 */
export class SessionCardDO {
  fetch(): Response {
    return new Response("gone", { status: 410 });
  }

  /** Cards may still have an alarm pending; let it end quietly. */
  alarm(): void {}
}
