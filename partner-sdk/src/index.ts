export interface ConduitClientOptions {
  readonly baseUrl: string;
}

export class ConduitClient {
  constructor(public readonly options: ConduitClientOptions) {}

  getBaseUrl(): string {
    return this.options.baseUrl;
  }
}

export function createClient(options: ConduitClientOptions): ConduitClient {
  return new ConduitClient(options);
}
