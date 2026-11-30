import { useState, useRef, ChangeEvent, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Upload, Copy, Check, Download } from "lucide-react";
import { Slider } from "@/components/ui/slider";
import { convertToAscii, generateAsciiPng } from "@/lib/ascii";
import { cn } from "@/lib/utils";
import { sanitizeAsciiHtml } from "@/lib/sanitize";

type PhosphorStyle = "green" | "amber" | "white" | "color";

const STYLE_CONFIG: Record<
    PhosphorStyle,
    { label: string; color: string; glow: string; swatch: string }
> = {
    green: {
        label: "Phosphor",
        color: "#39ff14",
        glow: "0 0 4px #39ff14, 0 0 9px rgba(57,255,20,0.45)",
        swatch: "#39ff14",
    },
    amber: {
        label: "Amber",
        color: "#ffb000",
        glow: "0 0 4px #ffb000, 0 0 9px rgba(255,176,0,0.45)",
        swatch: "#ffb000",
    },
    white: {
        label: "Mono",
        color: "#e6e6e6",
        glow: "0 0 3px rgba(230,230,230,0.35)",
        swatch: "#e6e6e6",
    },
    color: {
        label: "Full Color",
        color: "",
        glow: "",
        swatch: "linear-gradient(90deg,#ff2e88,#39ff14,#00b3ff)",
    },
};

export default function ImageToAsciiConverter() {
    const [imageSrc, setImageSrc] = useState<string | null>(null);
    const [asciiText, setAsciiText] = useState("");
    const [asciiHtml, setAsciiHtml] = useState<string | null>(null);
    const [style, setStyle] = useState<PhosphorStyle>("green");
    const [width, setWidth] = useState(120);
    const [contrast, setContrast] = useState(1.8);
    const [isProcessing, setIsProcessing] = useState(false);
    const [copied, setCopied] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => setImageSrc(ev.target?.result as string);
        reader.readAsDataURL(file);
    };

    // Re-process whenever the image or any setting changes.
    useEffect(() => {
        if (!imageSrc) {
            setAsciiText("");
            setAsciiHtml(null);
            return;
        }
        let cancelled = false;
        setIsProcessing(true);
        convertToAscii(imageSrc, {
            width,
            mode: style === "color" ? "color" : "mono",
            invert: true,
            charset: "jp2a",
            contrast,
            gamma: 0.9,
            dither: true,
        })
            .then((out) => {
                if (cancelled) return;
                setAsciiText(out.ascii_text);
                setAsciiHtml(out.html ?? null);
            })
            .catch(() => {
                if (!cancelled) setAsciiText("Error processing image");
            })
            .finally(() => {
                if (!cancelled) setIsProcessing(false);
            });
        return () => {
            cancelled = true;
        };
    }, [imageSrc, style, width, contrast]);

    const cfg = STYLE_CONFIG[style];

    const copyToClipboard = () => {
        navigator.clipboard.writeText(asciiText);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    const downloadTxt = () => {
        const blob = new Blob([asciiText], { type: "text/plain" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `ascii-art-${Date.now()}.txt`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const downloadPng = () => {
        if (!asciiText) return;
        const dataUrl = generateAsciiPng(asciiText, {
            width,
            height: asciiText.split("\n").length,
            mode: "mono",
            color: style === "color" ? "#ffffff" : cfg.color || "#ffffff",
        });
        const a = document.createElement("a");
        a.href = dataUrl;
        a.download = `ascii-art-${Date.now()}.png`;
        a.click();
    };

    const triggerFileInput = () => fileInputRef.current?.click();

    return (
        <div className="ascii-box p-6 space-y-6">
            <div className="flex items-center justify-between flex-wrap gap-2">
                <h2 className="ascii-highlight text-lg font-bold">Photo → CRT ASCII</h2>
                <input
                    type="file"
                    ref={fileInputRef}
                    onChange={handleFileChange}
                    accept="image/*"
                    className="hidden"
                />
                <Button
                    variant="outline"
                    onClick={triggerFileInput}
                    className="ascii-button border-ascii-border hover:bg-ascii-highlight hover:text-black"
                >
                    <Upload className="w-4 h-4 mr-2" />
                    {imageSrc ? "Change Image" : "Upload Image"}
                </Button>
            </div>

            {!imageSrc && (
                <div
                    className="border-2 border-dashed border-ascii-border p-12 text-center cursor-pointer hover:bg-ascii-highlight/5 transition-colors"
                    onClick={triggerFileInput}
                >
                    <div className="ascii-dim mb-2">Drop an image here or click to upload</div>
                    <div className="text-xs text-muted-foreground">Renders it as a glowing CRT-terminal portrait</div>
                </div>
            )}

            {imageSrc && (
                <div className="space-y-4">
                    {/* Style selector */}
                    <div className="flex flex-wrap gap-2">
                        {(Object.keys(STYLE_CONFIG) as PhosphorStyle[]).map((key) => {
                            const s = STYLE_CONFIG[key];
                            return (
                                <button
                                    key={key}
                                    onClick={() => setStyle(key)}
                                    className={cn(
                                        "flex items-center gap-2 px-3 py-1.5 text-xs border rounded transition-colors",
                                        style === key
                                            ? "border-ascii-highlight bg-ascii-highlight/10 ascii-highlight"
                                            : "border-ascii-border ascii-dim hover:ascii-text"
                                    )}
                                >
                                    <span
                                        className="w-3 h-3 rounded-full inline-block border border-black/40"
                                        style={{ background: s.swatch }}
                                    />
                                    {s.label}
                                </button>
                            );
                        })}
                    </div>

                    {/* Sliders */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-black/20 p-4 rounded border border-ascii-border">
                        <div className="space-y-2">
                            <div className="flex justify-between">
                                <label className="text-xs ascii-dim">Width</label>
                                <span className="text-xs ascii-highlight">{width} chars</span>
                            </div>
                            <Slider
                                value={[width]}
                                min={60}
                                max={220}
                                step={5}
                                onValueChange={(v) => setWidth(v[0])}
                            />
                        </div>
                        <div className="space-y-2">
                            <div className="flex justify-between">
                                <label className="text-xs ascii-dim">Contrast</label>
                                <span className="text-xs ascii-highlight">{contrast.toFixed(1)}x</span>
                            </div>
                            <Slider
                                value={[contrast]}
                                min={0.6}
                                max={3.0}
                                step={0.1}
                                onValueChange={(v) => setContrast(v[0])}
                            />
                        </div>
                    </div>

                    {/* Toolbar */}
                    <div className="flex justify-end gap-2">
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={copyToClipboard}
                            className="h-7 text-xs hover:bg-ascii-highlight hover:text-black"
                        >
                            {copied ? <Check className="w-3 h-3 mr-1" /> : <Copy className="w-3 h-3 mr-1" />}
                            Copy
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={downloadTxt}
                            className="h-7 text-xs hover:bg-ascii-highlight hover:text-black"
                        >
                            <Download className="w-3 h-3 mr-1" />
                            TXT
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={downloadPng}
                            className="h-7 text-xs hover:bg-ascii-highlight hover:text-black"
                        >
                            <Download className="w-3 h-3 mr-1" />
                            PNG
                        </Button>
                    </div>

                    {/* CRT preview */}
                    <div className="relative crt-glow bg-black rounded border border-ascii-border overflow-hidden">
                        {isProcessing && (
                            <div
                                className="absolute inset-0 flex items-center justify-center text-xs z-20 bg-black/60"
                                style={{ color: cfg.color || "#39ff14" }}
                            >
                                Converting…
                            </div>
                        )}
                        <div className="overflow-auto max-h-[520px] p-3 flex justify-center">
                            {style === "color" && asciiHtml ? (
                                <div dangerouslySetInnerHTML={{ __html: sanitizeAsciiHtml(asciiHtml) }} />
                            ) : (
                                <pre
                                    className="font-mono whitespace-pre"
                                    style={{
                                        color: cfg.color,
                                        textShadow: cfg.glow,
                                        fontSize: "7px",
                                        lineHeight: "7px",
                                        margin: 0,
                                    }}
                                >
                                    {asciiText}
                                </pre>
                            )}
                        </div>
                        {/* Scanline overlay sits on top of the text */}
                        <div className="scanlines absolute inset-0 pointer-events-none z-10" />
                    </div>
                </div>
            )}
        </div>
    );
}
