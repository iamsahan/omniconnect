export type WorkspaceRole = 'admin' | 'marketing' | 'support_agent' | 'analyst';
export type Platform = 'facebook' | 'instagram' | 'whatsapp';

export interface Workspace {
  id: string;
  name: string;
  created_at: string;
}

export interface Member {
  workspace_id: string;
  user_id: string;
  role: WorkspaceRole;
  display_name: string;
  email: string;
  created_at: string;
}

export interface ConnectedAccount {
  id: string;
  workspace_id: string;
  platform: Platform;
  external_id: string;
  display_name: string;
  status: 'connected' | 'disconnected' | 'reauth_required';
  connection_mode: 'oauth' | 'embedded_signup' | 'sandbox';
  metadata: Record<string, unknown>;
  granted_scopes: string[];
  connected_at: string;
}

export interface Conversation {
  id: string;
  workspace_id: string;
  account_id: string;
  platform: Platform;
  kind: 'message' | 'comment';
  external_thread_id: string;
  customer_external_id: string | null;
  customer_name: string | null;
  context: Record<string, string>;
  status: 'open' | 'pending' | 'resolved';
  assigned_to: string | null;
  last_message_at: string | null;
  last_message_preview: string | null;
  last_inbound_at: string | null;
  unread_count: number;
}

export interface Attachment {
  kind: 'image' | 'video' | 'audio' | 'document' | 'sticker';
  path: string | null;
  mime_type: string | null;
  filename: string | null;
  size: number | null;
  error?: 'too_large' | 'unavailable';
}

export interface Message {
  id: string;
  conversation_id: string;
  external_message_id: string;
  direction: 'inbound' | 'outbound';
  body: string;
  content_type: string;
  sender_name: string | null;
  sent_at: string;
  delivery_status: 'sent' | 'delivered' | 'read' | 'failed' | null;
  delivery_error: string | null;
  attachments: Attachment[];
  sent_by: string | null;
}

export interface SendOperation {
  id: string;
  conversation_id: string;
  status: 'sending' | 'sent' | 'failed' | 'uncertain';
  body: string;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
}

export const ROLE_LABELS: Record<WorkspaceRole, string> = {
  admin: 'Admin',
  marketing: 'Marketing',
  support_agent: 'Support Agent',
  analyst: 'Analyst',
};

export const PLATFORM_LABELS: Record<Platform, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  whatsapp: 'WhatsApp',
};
