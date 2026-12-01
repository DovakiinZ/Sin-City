import { useState, useEffect, useCallback, useMemo } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/context/AuthContext";

export interface Conversation {
    id: string;
    participant_1: string;
    participant_2: string;
    status: 'active' | 'archived' | 'blocked' | 'deleted';
    last_activity_at: string;
    created_at: string;
    other_user?: {
        id: string;
        username: string | null;
        avatar_url: string | null;
    };
    last_message?: {
        content: string | null;
        sender_id: string;
        created_at: string;
        media_type?: 'image' | 'video' | null;
        gif_url?: string | null;
        voice_url?: string | null;
    };
    unread_count?: number;
    /** Admin-mode only: label for a chat the viewer is not a participant in. */
    admin_label?: string;
}

const buildAdminLabel = (a?: string | null, b?: string | null) =>
    `${a || 'deleted user'} ↔ ${b || 'deleted user'}`;

/**
 * @param adminAll Admin moderation mode - loads every conversation on the site,
 *                 including ones the admin is not a participant in and ones the
 *                 participants have archived. RLS only permits this for admins.
 * @param includeArchived Include the viewer's archived chats. Archived chats are
 *                 never destroyed, they are just kept out of the default list.
 */
export function useConversations(adminAll = false, includeArchived = false) {
    const { user } = useAuth();
    const [conversations, setConversations] = useState<Conversation[]>([]);
    const [loading, setLoading] = useState(true);

    // Derived total unread - no separate state needed
    const totalUnread = useMemo(() =>
        conversations.reduce((sum, c) => sum + (c.unread_count || 0), 0),
        [conversations]);

    const loadConversations = useCallback(async () => {
        if (!user) {
            setConversations([]);
            setLoading(false);
            return;
        }

        try {
            // message_sessions.participant_* reference auth.users, not profiles, so
            // PostgREST cannot embed the profiles in this query (it answered 400
            // PGRST200). Load the sessions, then the profiles in one batch.
            let query = supabase
                .from("message_sessions")
                .select("*");

            if (!adminAll) {
                query = query
                    .or(`participant_1.eq.${user.id},participant_2.eq.${user.id}`)
                    .not("status", "eq", "blocked");
                if (!includeArchived) {
                    // Archived chats are hidden here, never deleted.
                    query = query.not("status", "in", "(archived,deleted)");
                }
            }

            const { data: rawSessions, error } = await query
                .order("last_activity_at", { ascending: false });

            if (error) {
                console.error("Session query error:", error);
                setConversations([]);
                setLoading(false);
                return;
            }

            if (!rawSessions || rawSessions.length === 0) {
                setConversations([]);
                setLoading(false);
                return;
            }

            const participantIds = [...new Set(
                rawSessions.flatMap(s => [s.participant_1, s.participant_2]).filter(Boolean)
            )] as string[];
            const { data: profiles } = participantIds.length > 0
                ? await supabase.from("profiles").select("id, username, avatar_url").in("id", participantIds)
                : { data: [] as { id: string; username: string | null; avatar_url: string | null }[] };
            const profileMap = new Map((profiles || []).map(p => [p.id, p]));

            const sessionData = rawSessions.map(s => ({
                ...s,
                participant_1_profile: profileMap.get(s.participant_1),
                participant_2_profile: profileMap.get(s.participant_2),
            }));

            // Map sessions with joined data
            const enriched = await Promise.all(sessionData.map(async (session) => {
                const isParticipant1 = session.participant_1 === user.id;
                const isParticipant = isParticipant1 || session.participant_2 === user.id;
                const otherUserProfile = isParticipant1
                    ? session.participant_2_profile
                    : session.participant_1_profile;

                // Fetch actual unread count from backend
                const { data: unreadCount } = await supabase.rpc('get_conversation_unread_count', {
                    p_session_id: session.id
                });

                // Fetch last message content
                const { data: lastMsg } = await supabase
                    .from("session_messages")
                    .select("content, media_type, gif_url, voice_url, created_at")
                    .eq("session_id", session.id)
                    .order("created_at", { ascending: false })
                    .limit(1)
                    .maybeSingle();

                // A deleted account leaves participant_* NULL and no profile,
                // so fall back to the username snapshot on the session.
                const otherSnapshot = isParticipant1
                    ? session.participant_2_username
                    : session.participant_1_username;

                return {
                    id: session.id,
                    participant_1: session.participant_1,
                    participant_2: session.participant_2,
                    status: session.status,
                    last_activity_at: session.last_activity_at,
                    created_at: session.created_at,
                    other_user: otherUserProfile ? {
                        id: otherUserProfile.id,
                        username: otherUserProfile.username,
                        avatar_url: otherUserProfile.avatar_url
                    } : otherSnapshot ? {
                        id: '',
                        username: otherSnapshot,
                        avatar_url: null
                    } : undefined,
                    admin_label: isParticipant ? undefined : buildAdminLabel(
                        session.participant_1_profile?.username || session.participant_1_username,
                        session.participant_2_profile?.username || session.participant_2_username
                    ),
                    unread_count: unreadCount || 0,
                    last_message: lastMsg ? {
                        content: lastMsg.content,
                        sender_id: '', // Not strictly needed here but following interface
                        created_at: lastMsg.created_at,
                        media_type: lastMsg.media_type,
                        gif_url: lastMsg.gif_url,
                        voice_url: lastMsg.voice_url
                    } : undefined
                } as Conversation;
            }));

            setConversations(enriched);
        } catch (error) {
            console.error("Error loading conversations:", error);
        } finally {
            setLoading(false);
        }
    }, [user, adminAll, includeArchived]);

    // Stable markAsRead function
    const markAsRead = useCallback(async (sessionId: string) => {
        if (!user) return;

        // Optimistic update
        setConversations(prev => prev.map(c =>
            c.id === sessionId ? { ...c, unread_count: 0 } : c
        ));

        try {
            await supabase.rpc('mark_session_as_read', {
                target_session_id: sessionId
            });
        } catch (error) {
            console.error("Error marking session as read:", error);
        }
    }, [user]);

    useEffect(() => {
        loadConversations();

        if (!user) return;

        const channel = supabase
            .channel(`conversations:${user.id}`)
            .on(
                "postgres_changes",
                {
                    event: "INSERT",
                    schema: "public",
                    table: "session_messages",
                },
                () => loadConversations()
            )
            .subscribe();

        return () => {
            supabase.removeChannel(channel);
        };
    }, [user, loadConversations]);

    return {
        conversations,
        loading,
        totalUnread,
        refresh: loadConversations,
        markAsRead
    };
}
