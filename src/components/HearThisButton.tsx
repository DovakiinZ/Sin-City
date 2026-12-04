import { useState } from "react";
import { Music, Play, Users } from "lucide-react";
import { useMusicLinks } from "@/hooks/useMusicLinks";
import LiveListenersModal from "./effects/LiveListenersModal";
import { usePlayer } from "@/context/PlayerContext";
import type { PlayerTrack } from "@/lib/player/types";

/**
 * Hands the catalogue to the dock. This used to call window.open() for every
 * transport button, which threw the reader out of the site; playback now lives
 * in MusicDock and this is just the entry point.
 */
const HearThisButton = () => {
    const [isLiveModalOpen, setIsLiveModalOpen] = useState(false);
    const { musicLinks: allMusicLinks, loading } = useMusicLinks();
    const player = usePlayer();

    const musicLinks = allMusicLinks.filter((link) => !link.is_hidden);

    const tracks: PlayerTrack[] = musicLinks.map((link) => ({
        id: link.id,
        title: link.title,
        platform: link.platform,
        url: link.url,
    }));

    const start = () => {
        if (tracks.length === 0) return;
        // The catalogue is passed as the radio's pool, and radio defaults on
        // here: this button *is* the whole catalogue, so an endless queue is
        // what pressing it means. A remembered preference still wins.
        player.loadQueue(tracks, 0, true, { radio: true, catalogue: tracks });
        player.setDrawerOpen(true);
    };

    if (loading) {
        return (
            <div className="w-full ascii-box p-4 opacity-50">
                <div className="flex items-center justify-center">
                    <Music className="w-5 h-5 ascii-highlight animate-pulse" />
                    <pre className="ascii-dim text-xs ml-2">Loading...</pre>
                </div>
            </div>
        );
    }

    return (
        <div className="w-full ascii-box p-4 space-y-3 relative">
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                    <Music className="w-5 h-5 ascii-highlight" />
                    <div className="text-left">
                        <pre className="ascii-highlight text-sm font-bold">HEAR THIS</pre>
                        <div className="flex items-center gap-2 mt-0.5">
                            <pre className="ascii-dim text-xs">
                                {tracks.length > 0 ? `${tracks.length} songs` : "No songs yet"}
                            </pre>
                            <button
                                onClick={() => setIsLiveModalOpen(true)}
                                className="flex items-center gap-1 text-[10px] text-green-500/80 hover:text-green-400 border border-green-900/50 hover:border-green-500/50 rounded px-1.5 py-0.5 transition-colors bg-green-950/20"
                                title="See who is listening to Spotify live"
                            >
                                <Users className="w-3 h-3" />
                                Live
                            </button>
                        </div>
                    </div>
                </div>
                <div className="ascii-dim text-xs hidden sm:block">🎵</div>
            </div>

            {tracks.length > 0 ? (
                <div className="border-t border-ascii-border pt-3">
                    <button
                        onClick={start}
                        className="w-full flex items-center justify-center gap-2 ascii-nav-link hover:ascii-highlight p-2 border border-ascii-border transition-colors bg-ascii-highlight/10"
                    >
                        <Play className="w-4 h-4" />
                        <pre className="text-xs">PLAY IN DOCK</pre>
                    </button>
                    <pre className="ascii-dim text-[10px] mt-2 text-center">
                        plays at the bottom of the page — you stay here
                    </pre>
                </div>
            ) : (
                <div className="border-t border-ascii-border pt-3">
                    <pre className="ascii-dim text-[10px]">
                        Admin can add songs in the Admin Dashboard.
                    </pre>
                </div>
            )}

            <LiveListenersModal isOpen={isLiveModalOpen} onClose={() => setIsLiveModalOpen(false)} />
        </div>
    );
};

export default HearThisButton;
