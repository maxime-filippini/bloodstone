// Plays Cloudflare Access: publishes signing keys and signs tokens for any identity.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

export const audience = "local";

export interface TokenOptions {
  readonly audience?: string;
  readonly issuer?: string;
  readonly expiresIn?: string | null;
  /** Sign with a key that Access never published, under the published key's ID. */
  readonly forged?: boolean;
}

export const startFakeAccess = async () => {
  const [published, unpublished] = await Promise.all([
    generateKeyPair("RS256"),
    generateKeyPair("RS256"),
  ]);
  const keys = [{ ...(await exportJWK(published.publicKey)), kid: "k1", alg: "RS256" }];
  const server = createServer((request, response) => {
    response.statusCode = request.url === "/cdn-cgi/access/certs" ? 200 : 404;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ keys }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    issuer,
    sign: (claims: Record<string, unknown>, options: TokenOptions = {}) => {
      const token = new SignJWT(claims)
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(options.issuer ?? issuer)
        .setAudience(options.audience ?? audience)
        .setIssuedAt();
      if (options.expiresIn !== null) token.setExpirationTime(options.expiresIn ?? "5m");
      return token.sign((options.forged ? unpublished : published).privateKey);
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
};

export type FakeAccess = Awaited<ReturnType<typeof startFakeAccess>>;
