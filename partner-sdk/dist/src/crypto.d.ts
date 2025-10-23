export interface Ed25519KeyPair {
    privateKeyB64Url: string;
    publicKeyB64Url: string;
}
export declare function generateEd25519KeyPair(): Promise<Ed25519KeyPair>;
export declare function decodePrivateKey(privateKeyB64Url: string): Uint8Array;
export declare function decodePublicKey(publicKeyB64Url: string): Uint8Array;
export declare function derivePublicKeyB64Url(privateKeyB64Url: string): Promise<string>;
//# sourceMappingURL=crypto.d.ts.map