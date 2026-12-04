import { useState, useEffect, lazy, Suspense } from "react";
import { Terminal } from "lucide-react";
import { Analytics } from "@vercel/analytics/react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "@/context/AuthContext";
import { ThemeProvider } from "@/context/ThemeContext";
import MatrixRain from "@/components/effects/MatrixRain";
import { usePresence } from "./hooks/usePresence";
import useKonamiCode from "@/hooks/useKonamiCode";
const Login = lazy(() => import("./pages/Login"));
const Register = lazy(() => import("./pages/Register"));
const AdminMFAEnrollment = lazy(() => import("./pages/AdminMFAEnrollment"));
const ForgotPassword = lazy(() => import("./pages/ForgotPassword"));
const ResetPassword = lazy(() => import("./pages/ResetPassword"));
const Profile = lazy(() => import("./pages/Profile"));
const ProfileEdit = lazy(() => import("./pages/ProfileEdit"));
import Index from "./pages/Index";
import ManagePosts from "./pages/ManagePosts";
const NotFound = lazy(() => import("./pages/NotFound"));
import Posts from "./pages/Posts";
import PostDetail from "./pages/PostDetail";
import SearchResults from "./pages/SearchResults";
import UserProfile from "./pages/UserProfile";
const Bookmarks = lazy(() => import("./pages/Bookmarks"));
const CreatePost = lazy(() => import("./pages/CreatePost"));
const Drafts = lazy(() => import("./pages/Drafts"));
const AdminDashboard = lazy(() => import("./pages/AdminDashboard"));
const About = lazy(() => import("./pages/About"));
const Contact = lazy(() => import("./pages/Contact"));
const AsciiTools = lazy(() => import("./pages/AsciiTools"));
const AsciiGallery = lazy(() => import("./pages/AsciiGallery"));
const ThreadView = lazy(() => import("./pages/ThreadView"));
const ChatPage = lazy(() => import("./pages/ChatPage"));
const Leaderboard = lazy(() => import("./pages/Leaderboard"));
import QuickCreateButton from "./components/QuickCreateButton";
import BootSequence from "./components/BootSequence";
import ScanlineEffect from "./components/ScanlineEffect";
import TerminalCommand from "./components/TerminalCommand";
import PageTransition from "./components/PageTransition";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import useGuestFingerprint from "./hooks/useGuestFingerprint";
import useAnalytics from "./hooks/useAnalytics";
import EasterEggs from "./components/effects/EasterEggs";
import { useSpotifyPresence } from "./hooks/useSpotifyPresence";
import VerifyEmailBanner from "@/components/VerifyEmailBanner";
import RestrictionGuard from "@/components/RestrictionGuard";
import VpnGuard from "@/components/VpnGuard";
import { PlayerProvider } from "@/context/PlayerContext";
import MusicDock from "@/components/player/MusicDock";
import RadioAutostart from "@/components/player/RadioAutostart";
const VerifyEmail = lazy(() => import("./pages/VerifyEmail"));

const queryClient = new QueryClient();

const AppContent = () => {
  const [showTerminal, setShowTerminal] = useState(false);
  const { user, loading } = useAuth();
  const location = useLocation();
  const showMatrix = useKonamiCode();

  // Polling for Spotify status
  useSpotifyPresence();

  // Capture Guest Fingerprint & Logging
  const { createOrUpdateGuest, fingerprint, guestId } = useGuestFingerprint();

  // First-party page-view / engagement analytics
  useAnalytics({ userId: user?.id, guestId });

  useEffect(() => {
    // If not loading and no user, log as guest
    // Always call createOrUpdateGuest — the DB upsert handles dedup
    if (!loading && !user && fingerprint) {
      createOrUpdateGuest();
    }
  }, [loading, user, fingerprint, createOrUpdateGuest]);

  // Track user presence (heartbeat every 30s)
  usePresence();

  // Handle password recovery redirect
  useEffect(() => {
    const hash = window.location.hash;
    if (hash && hash.includes('type=recovery')) {
      // If we're not already on the reset-password page, redirect there
      if (location.pathname !== '/reset-password') {
        window.location.href = `/reset-password${hash}`;
      }
    }
  }, [location.pathname]);

  useKeyboardShortcuts({
    onHelp: () => {
      console.log("Help triggered");
    },
    onTerminal: () => setShowTerminal(!showTerminal),
  });

  useEffect(() => {
    const handleKeyPress = (e: KeyboardEvent) => {
      if (e.key === "~" || e.key === "`") {
        e.preventDefault();
        setShowTerminal(!showTerminal);
      }
      if (e.key === "Escape" && showTerminal) {
        setShowTerminal(false);
      }
    };

    window.addEventListener("keydown", handleKeyPress);
    return () => window.removeEventListener("keydown", handleKeyPress);
  }, [showTerminal]);

  return (
    // Visit check-in (last activity + server-side IP) and VPN gate
    <VpnGuard>
      {/* Playback state lives above <Routes> so navigation cannot interrupt it.
          TerminalCommand is inside too — its mood commands call usePlayer(). */}
      <PlayerProvider>
      <ScanlineEffect />
      {showTerminal && <TerminalCommand onClose={() => setShowTerminal(false)} />}
      <VerifyEmailBanner />
      <PageTransition>
        <Suspense fallback={<div className="min-h-screen flex items-center justify-center bg-background"><div className="text-primary animate-pulse">Loading...</div></div>}>
          <RestrictionGuard>
            <Routes>
              <Route path="/" element={<Index />} />
              <Route path="/manage" element={<ManagePosts />} />
              <Route path="/posts" element={<Posts />} />
              <Route path="/post/:slug" element={<PostDetail />} />
              <Route path="/thread/:threadId" element={<ThreadView />} />
              <Route path="/search" element={<SearchResults />} />
              <Route path="/user/:username" element={<UserProfile />} />
              <Route path="/u/:username" element={<UserProfile />} />
              <Route path="/bookmarks" element={<Bookmarks />} />
              <Route path="/drafts" element={<Drafts />} />
              <Route path="/create" element={<CreatePost />} />
              <Route path="/admin/mfa" element={<AdminMFAEnrollment />} />
              <Route path="/crowd" element={<AdminDashboard />} />
              <Route path="/about" element={<About />} />
              <Route path="/contact" element={<Contact />} />
              <Route path="/ascii" element={<AsciiTools />} />
              <Route path="/ascii/gallery" element={<AsciiGallery />} />
              <Route path="/login" element={<Login />} />
              <Route path="/register" element={<Register />} />
              <Route path="/forgot-password" element={<ForgotPassword />} />
              <Route path="/reset-password" element={<ResetPassword />} />
              <Route path="/profile" element={<Profile />} />
              <Route path="/profile/edit" element={<ProfileEdit />} />
              <Route path="/chat" element={<ChatPage />} />
              <Route path="/leaderboard" element={<Leaderboard />} />
              {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
              <Route path="/verify" element={<VerifyEmail />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </RestrictionGuard>
        </Suspense>
      </PageTransition>

      {/* Quick Create FAB - hidden on mobile to avoid conflict with terminal */}
      <div className="hidden md:block">
        <QuickCreateButton />
      </div>

      {/* Chat is now accessed via /chat route */}

      {/* Mounted once, outside the router, so playback survives navigation. */}
      <MusicDock />
      {/* Renders nothing; starts a radio on a returning listener's first
          interaction. Must sit here rather than in a page, for the same
          reason the dock does. */}
      <RadioAutostart />
      </PlayerProvider>
    </VpnGuard>
  );
};

const App = () => {
  const [showBoot, setShowBoot] = useState(true);
  const [hasBooted, setHasBooted] = useState(false);

  useEffect(() => {
    // Check if user has already seen boot sequence in this session
    const booted = sessionStorage.getItem("hasBooted");
    // Skip boot sequence if there's a password recovery token
    const hash = window.location.hash;
    const isRecovery = hash && hash.includes('type=recovery');

    if (booted || isRecovery) {
      setShowBoot(false);
      setHasBooted(true);
      if (isRecovery) {
        sessionStorage.setItem("hasBooted", "true");
      }
    }
  }, []);

  const handleBootComplete = () => {
    sessionStorage.setItem("hasBooted", "true");
    setShowBoot(false);
    setHasBooted(true);
  };

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <ThemeProvider defaultTheme="dark" storageKey="vite-ui-theme">
            <TooltipProvider>
              {showBoot && <BootSequence onComplete={handleBootComplete} />}
              {hasBooted && <AppContent />}
              <EasterEggs />
              <Toaster />
              <Sonner />
              <Analytics />
            </TooltipProvider>
          </ThemeProvider>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
};

export default App;
