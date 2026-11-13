import { GatepointClient, GatepointHttpError, type GatepointClientOptions } from "./client.js";
import { derivePublicKeyB64Url } from "./crypto.js";

export interface GatepointAgentOptions extends GatepointClientOptions {
  /**
   * Automatically register the agent with the gateway the first time it is used.
   * Defaults to `true`.
   */
  readonly autoRegister?: boolean;

  /**
   * Automatically issue a short-lived agent certificate after registration.
   * Defaults to `true`.
   */
  readonly autoIssueCertificate?: boolean;
}

export class GatepointAgent {
  private readonly client: GatepointClient;

  private readonly autoRegister: boolean;

  private readonly autoIssueCertificate: boolean;

  private registered = false;

  private registrationPromise?: Promise<void>;

  constructor(options: GatepointAgentOptions) {
    this.client = new GatepointClient(options);
    this.autoRegister = options.autoRegister ?? true;
    this.autoIssueCertificate = options.autoIssueCertificate ?? true;
  }

  private async performRegistration(): Promise<void> {
    if (this.registered) {
      return;
    }

    try {
      await this.client.registerAgent();
    } catch (error) {
      if (error instanceof GatepointHttpError && error.status === 409) {
        // Already registered – continue with the existing agent record.
      } else {
        throw error;
      }
    }

    if (this.autoIssueCertificate) {
      const publicKey = await derivePublicKeyB64Url(this.client.options.agentPrivateKey);
      await this.client.issueCertificate(publicKey);
    }

    this.registered = true;
  }

  private async ensureRegistered(): Promise<void> {
    if (this.registered) {
      return;
    }

    if (!this.registrationPromise) {
      if (!this.autoRegister) {
        throw new Error("Agent must be registered before it can interact with Gatepoint. Call agent.register() first.");
      }

      this.registrationPromise = this.performRegistration();
    }

    await this.registrationPromise;
  }

  private async ensureReady(): Promise<void> {
    await this.ensureRegistered();
  }

  /**
   * Ensures the agent is registered and has an active certificate. Useful when
   * performing any setup before the agent starts receiving requests.
   */
  async ready(): Promise<void> {
    await this.ensureReady();
  }

  /**
   * Registers the agent with Gatepoint if it has not been registered yet. This is
   * required before calling the gateway when {@link GatepointAgentOptions.autoRegister}
   * is set to `false`.
   */
  async register(): Promise<void> {
    if (!this.registrationPromise || this.registered) {
      this.registrationPromise = this.performRegistration();
    }

    await this.registrationPromise;
  }

  /**
   * Direct access to the underlying low-level client for advanced workflows.
   */
  getClient(): GatepointClient {
    return this.client;
  }
}

export const createGatepointAgent = (options: GatepointAgentOptions): GatepointAgent => new GatepointAgent(options);

// Deprecated names from before the Conduit -> Gatepoint rename. Kept so existing code keeps working.
/** @deprecated use GatepointAgent */
export const ConduitAgent = GatepointAgent;
/** @deprecated use GatepointAgent */
export type ConduitAgent = GatepointAgent;
/** @deprecated use GatepointAgentOptions */
export type ConduitAgentOptions = GatepointAgentOptions;
/** @deprecated use createGatepointAgent */
export const createConduitAgent = createGatepointAgent;
