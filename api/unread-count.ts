import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.VITE_SUPABASE_URL!;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY || '';

// Service role is used ONLY to validate the bearer token below. The query
// itself runs under the caller's own JWT with the anon key, so RLS applies.
const supabase = createClient(supabaseUrl, supabaseServiceKey);

export default async function handler(req: Request): Promise<Response> {
    // Only allow GET requests
    if (req.method !== 'GET') {
        return new Response(
            JSON.stringify({ error: 'Method not allowed' }),
            {
                status: 405,
                headers: { 'Content-Type': 'application/json' }
            }
        );
    }

    try {
        // Get auth token from request
        const authHeader = req.headers.get('authorization');
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return new Response(
                JSON.stringify({ error: 'Unauthorized' }),
                {
                    status: 401,
                    headers: { 'Content-Type': 'application/json' }
                }
            );
        }

        if (!supabaseAnonKey) {
            console.error('[unread-count] VITE_SUPABASE_ANON_KEY is not configured');
            return new Response(
                JSON.stringify({ error: 'Server configuration error' }),
                { status: 500, headers: { 'Content-Type': 'application/json' } }
            );
        }

        const token = authHeader.replace('Bearer ', '');

        // Verify user session
        const { data: { user }, error: authError } = await supabase.auth.getUser(token);

        if (authError || !user) {
            return new Response(
                JSON.stringify({ error: 'Invalid or expired token' }),
                {
                    status: 401,
                    headers: { 'Content-Type': 'application/json' }
                }
            );
        }

        // Run the count as the user, not as the service role.
        //
        // This previously passed the service-role key as `apikey` while
        // overriding `Authorization` with the user's JWT. PostgREST takes the
        // role from the Authorization header, so RLS did still apply — but the
        // pattern is one override away from running the query with RLS
        // bypassed, and nothing in the file said so. Using the anon key makes
        // the intent explicit and removes the service-role key from the path
        // entirely.
        const supabaseWithAuth = createClient(supabaseUrl, supabaseAnonKey, {
            global: { headers: { Authorization: authHeader } },
            auth: { persistSession: false },
        });

        const { data, error } = await supabaseWithAuth.rpc('get_global_unread_count');

        if (error) {
            console.error('Error fetching unread count:', error);
            return new Response(
                JSON.stringify({ error: 'Failed to fetch unread count' }),
                {
                    status: 500,
                    headers: { 'Content-Type': 'application/json' }
                }
            );
        }

        // Return the unread count
        return new Response(
            JSON.stringify({ unread_count: data || 0 }),
            {
                status: 200,
                headers: {
                    'Content-Type': 'application/json',
                    'Cache-Control': 'no-cache, no-store, must-revalidate'
                }
            }
        );
    } catch (error) {
        console.error('Unexpected error in unread-count API:', error);
        return new Response(
            JSON.stringify({ error: 'Internal server error' }),
            {
                status: 500,
                headers: { 'Content-Type': 'application/json' }
            }
        );
    }
}
