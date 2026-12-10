import { invitationDeliveryHandler } from '../_shared/invitationDeliveryHandler.ts';
// Deliberately unavailable outside injected local tests. Real delivery requires
// separately reviewed activation, tracking settings, sender and secret setup.
Deno.serve(invitationDeliveryHandler({enabled:false,url:'',anonKey:'',serviceKey:'',encryptionKey:'',environment:'',project:'',origin:'',apiKey:'',sender:''}));
