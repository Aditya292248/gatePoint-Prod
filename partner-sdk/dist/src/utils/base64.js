export function toBase64Url(value) {
    return Buffer.from(value).toString("base64url");
}
export function fromBase64Url(value) {
    return Buffer.from(value, "base64url");
}
