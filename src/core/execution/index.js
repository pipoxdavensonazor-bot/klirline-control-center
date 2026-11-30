// CORE — point d'entrée du moteur d'exécution.
export * from "./provider.js";
export { httpTransport, inProcessTransport } from "./transport.js";
export { grokBotPollProvider, PROVIDER_ID as GROK_BOT_POLL, DELIVERABLE_MAX } from "./grok-bot-poll.js";
export { ActionDenied, authorizeAction, guardConnector, payloadSha256, requestApproval, runGuardedAction } from "./action-gate.js";
