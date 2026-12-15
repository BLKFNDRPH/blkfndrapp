/**
 * The SEP-1 stellar.toml this app publishes at /.well-known/stellar.toml.
 *
 * Only public values: the network passphrase, the SEP-10 endpoint and the
 * SEP-10 signing PUBLIC key. The signing key is deliberately NOT listed under
 * ACCOUNTS: it controls no funds and is never funded on-chain.
 */
export interface StellarTomlInput {
  networkPassphrase: string;
  /** Full https URL of the SEP-10 endpoint. */
  webAuthEndpoint: string;
  /** G... public key of the SEP-10 signing keypair. */
  signingKey: string;
  /** Public origin, e.g. https://blkfndr.com. */
  orgUrl: string;
  horizonUrl?: string;
  /** "Testnet" or "Mainnet", from the same flag as the passphrase. */
  networkName: string;
}

const quote = (value: string) => JSON.stringify(value); // TOML basic strings share JSON escaping for these values

export function buildStellarToml(input: StellarTomlInput): string {
  const lines = [
    `# Blkfndr stellar.toml (SEP-1). ${input.networkName}.`,
    'VERSION = "2.7.0"',
    "",
    `NETWORK_PASSPHRASE = ${quote(input.networkPassphrase)}`,
    `WEB_AUTH_ENDPOINT = ${quote(input.webAuthEndpoint)}`,
    `SIGNING_KEY = ${quote(input.signingKey)}`,
  ];
  if (input.horizonUrl) lines.push(`HORIZON_URL = ${quote(input.horizonUrl)}`);
  lines.push(
    "",
    "[DOCUMENTATION]",
    'ORG_NAME = "Blkfndr"',
    `ORG_URL = ${quote(input.orgUrl)}`,
    `ORG_DESCRIPTION = ${quote(`Bonded, stakeholder-governed project vaults on Stellar. ${input.networkName}.`)}`,
    "",
  );
  return lines.join("\n");
}
