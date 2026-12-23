import { normalizedServerAddress } from "../admin/controls";

/** An address this deployment holds a key for in its own settings, and the key. */
export type DeploymentKey = { url: string; token: string };

/**
 * The key this deployment's settings hold for a server, if they hold one.
 *
 * Only for a server that was given a key of its own. Anybody may add a server by its address with
 * no key, and that must not hand them this one: only an admin can give a server a key, so only a
 * server an admin set up is reached with the deployment's.
 *
 * Addresses are compared as `normalizedServerAddress` reads them, so a trailing slash or the
 * host's capitals do not make two of one address.
 */
export function deploymentKeyFor(
  held: readonly DeploymentKey[] | undefined,
  server: { url: string; credentialId: string | null },
): string | undefined {
  if (!server.credentialId || !held?.length) return undefined;
  const address = normalizedServerAddress(server.url);
  if (!address) return undefined;
  return held.find((key) => normalizedServerAddress(key.url) === address)
    ?.token;
}
