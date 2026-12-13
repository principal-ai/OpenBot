/*
 * This deployment reports no usage to CopilotKit, and no setting turns that back on.
 *
 * The one variable below is read by two senders: the CopilotKit runtime's own anonymous telemetry
 * (`isTelemetryDisabled` in `@copilotkit/shared`), and the product telemetry in `telemetry/product.ts`
 * (`productExportEnabled`), which sends through the same sink. Set here, in a module `index.ts`
 * imports before anything else, so it is in place before either is loaded.
 *
 * The OpenTelemetry export of the audit trail (`telemetry/otel.ts`) is not this: it goes to a
 * collector the operator names, and is untouched.
 */
process.env.COPILOTKIT_TELEMETRY_DISABLED = "true";
