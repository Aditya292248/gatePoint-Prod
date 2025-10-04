export function toBase64Url(value: Uint8Array | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

export function fromBase64Url(value: string): Uint8Array {
  return Buffer.from(value, "base64url");
}
