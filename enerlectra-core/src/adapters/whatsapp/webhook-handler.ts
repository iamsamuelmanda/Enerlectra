/**
 * Inert compatibility boundary. No WhatsApp or bot traffic is accepted until
 * an Inalectra channel adapter can establish a verified actor and membership.
 */
export class WhatsAppWebhookHandler {
  async handleIncomingMessage(): Promise<never> {
    throw new Error('WHATSAPP_V2_IDENTITY_ADAPTER_NOT_CONFIGURED');
  }
}
