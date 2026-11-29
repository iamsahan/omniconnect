import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import type { Conversation, Member, Message, SendOperation } from '../../lib/types';

export function useConversations(workspaceId: string) {
  return useQuery({
    queryKey: ['conversations', workspaceId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('conversations')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .limit(200);
      if (error) throw error;
      return data as Conversation[];
    },
  });
}

export function useMessages(conversationId: string | undefined) {
  return useQuery({
    queryKey: ['messages', conversationId],
    enabled: Boolean(conversationId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('messages')
        .select('id, conversation_id, external_message_id, direction, body, content_type, sender_name, sent_at, delivery_status, delivery_error, attachments, sent_by')
        .eq('conversation_id', conversationId!)
        .order('sent_at')
        .limit(500);
      if (error) throw error;
      return data as Message[];
    },
  });
}

export function useOpenSends(conversationId: string | undefined) {
  return useQuery({
    queryKey: ['sends', conversationId],
    enabled: Boolean(conversationId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('send_operations')
        .select('id, conversation_id, status, body, error_code, error_message, created_at')
        .eq('conversation_id', conversationId!)
        .in('status', ['sending', 'uncertain'])
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data as SendOperation[];
    },
  });
}

export function useMembers(workspaceId: string) {
  return useQuery({
    queryKey: ['members', workspaceId],
    queryFn: async () => {
      const { data, error } = await supabase.from('workspace_members').select('*').eq('workspace_id', workspaceId).order('created_at');
      if (error) throw error;
      return data as Member[];
    },
  });
}

// Realtime: RLS filters postgres_changes, so each user only receives rows they can read.
export function useInboxRealtime(workspaceId: string) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const filter = `workspace_id=eq.${workspaceId}`;
    const channel = supabase
      .channel(`inbox:${workspaceId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'conversations', filter }, () =>
        queryClient.invalidateQueries({ queryKey: ['conversations', workspaceId] }),
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages', filter }, (payload) => {
        const row = (payload.new ?? payload.old) as { conversation_id?: string };
        queryClient.invalidateQueries({ queryKey: ['messages', row.conversation_id] });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'send_operations', filter }, (payload) => {
        const row = (payload.new ?? payload.old) as { conversation_id?: string };
        queryClient.invalidateQueries({ queryKey: ['sends', row.conversation_id] });
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [workspaceId, queryClient]);
}

// Re-renders every 30s so the 24-hour window countdown stays current.
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

const WINDOW_MS = 24 * 60 * 60 * 1000;

export function replyWindow(conversation: Conversation, now: number): { open: boolean; label: string } {
  if (conversation.kind === 'comment') return { open: true, label: 'Public comment reply' };
  if (!conversation.last_inbound_at) return { open: false, label: 'Waiting for the customer to message first' };
  const remaining = new Date(conversation.last_inbound_at).getTime() + WINDOW_MS - now;
  if (remaining <= 0) return { open: false, label: '24-hour reply window closed' };
  const hours = Math.floor(remaining / 3_600_000);
  const minutes = Math.floor((remaining % 3_600_000) / 60_000);
  return { open: true, label: `Reply window: ${hours}h ${minutes}m left` };
}

// Short-lived signed URLs for private media; storage RLS decides who may sign them.
export function useMediaUrls(paths: string[]) {
  const key = paths.slice().sort().join('|');
  return useQuery({
    queryKey: ['media-urls', key],
    enabled: paths.length > 0,
    staleTime: 50 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.storage.from('message-media').createSignedUrls(paths, 3600);
      if (error) throw error;
      return Object.fromEntries((data ?? []).filter((d) => d.signedUrl).map((d) => [d.path, d.signedUrl])) as Record<string, string>;
    },
  });
}

const PREVIEW_LABELS: Record<string, string> = {
  image: 'Photo',
  video: 'Video',
  audio: 'Audio',
  voice: 'Voice message',
  document: 'Document',
  file: 'File',
  sticker: 'Sticker',
};

// Turns stored placeholders like "[image]" into readable previews.
export function previewText(preview: string | null): string {
  const match = /^\[(\w+)\]$/.exec(preview ?? '');
  return match ? PREVIEW_LABELS[match[1]] ?? 'Attachment' : preview ?? '';
}
