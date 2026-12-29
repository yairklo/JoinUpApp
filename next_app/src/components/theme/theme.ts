"use client";
import { createTheme, ThemeOptions } from "@mui/material/styles";
import { AUTOCOMPLETE_COPY } from "@joinup/shared/autocompleteCopy";
import { RATINGS_COPY, ratingsStarLabel } from "@joinup/shared/ratingsCopy";

// ─── Soft, modern shadow scale (replaces harsh MUI defaults) ───
const softShadows = [
  "none",
  "0 1px 2px rgba(15,23,42,0.06)",
  "0 1px 3px rgba(15,23,42,0.08), 0 1px 2px rgba(15,23,42,0.04)",
  "0 4px 12px rgba(15,23,42,0.08), 0 1px 3px rgba(15,23,42,0.05)",
  "0 8px 20px rgba(15,23,42,0.10), 0 2px 6px rgba(15,23,42,0.05)",
  "0 12px 28px rgba(15,23,42,0.12), 0 4px 8px rgba(15,23,42,0.06)",
  ...Array.from({ length: 19 }, (_, i) => `0 ${12 + i}px ${30 + i * 2}px rgba(15,23,42,0.14)`),
] as unknown as ThemeOptions["shadows"];

const typographyOptions: ThemeOptions["typography"] = {
  fontFamily: "var(--font-heebo), 'Heebo', 'Segoe UI', system-ui, sans-serif",
  h1: { fontWeight: 800, letterSpacing: "-0.02em" },
  h2: { fontWeight: 800, letterSpacing: "-0.02em" },
  h3: { fontWeight: 700, letterSpacing: "-0.01em" },
  h4: { fontWeight: 700 },
  h5: { fontWeight: 700 },
  h6: { fontWeight: 700 },
  subtitle1: { fontWeight: 600 },
  subtitle2: { fontWeight: 600 },
  button: { fontWeight: 700 },
};

// Component overrides shared by both modes
const componentOverrides: ThemeOptions["components"] = {
  MuiButton: {
    defaultProps: { disableElevation: true },
    styleOverrides: {
      root: {
        borderRadius: 999,
        textTransform: "none",
        fontWeight: 700,
        transition: "transform 150ms cubic-bezier(0.16, 1, 0.3, 1), box-shadow 150ms ease, background-color 150ms ease",
        "&:active": { transform: "scale(0.97)" },
      },
      sizeSmall: { paddingInline: 14 },
      sizeLarge: { paddingBlock: 10, paddingInline: 26 },
    },
  },
  MuiCard: {
    styleOverrides: {
      root: ({ theme }) => ({
        borderRadius: 20,
        border: `1px solid ${theme.palette.divider}`,
        backgroundImage: "none",
      }),
    },
  },
  MuiPaper: {
    styleOverrides: {
      root: { backgroundImage: "none" },
      rounded: { borderRadius: 16 },
    },
  },
  MuiChip: {
    styleOverrides: {
      root: { fontWeight: 600 },
    },
  },
  MuiIconButton: {
    styleOverrides: {
      root: {
        transition: "transform 150ms cubic-bezier(0.16, 1, 0.3, 1), background-color 150ms ease",
        "&:active": { transform: "scale(0.92)" },
      },
    },
  },
  MuiButtonBase: {
    defaultProps: { disableRipple: false },
    styleOverrides: {
      root: {
        "&.Mui-focusVisible": {
          outline: "2px solid currentColor",
          outlineOffset: 2,
        },
      },
    },
  },
  MuiOutlinedInput: {
    styleOverrides: {
      root: { borderRadius: 12 },
    },
  },
  MuiDialog: {
    styleOverrides: {
      paper: ({ theme }) => ({
        borderRadius: 20,
        // Phones (<= 360px content): keep a 16px gutter instead of MUI's 32px so forms and
        // action rows have room; never touch fullScreen dialogs (margin 0, full width).
        [theme.breakpoints.down("sm")]: {
          "&:not(.MuiDialog-paperFullScreen)": {
            margin: 16,
            maxWidth: "calc(100% - 32px)",
            maxHeight: "calc(100% - 32px)",
          },
          // fullWidth dialogs are sized with width: calc(100% - 64px); keep them in step with the margin.
          "&.MuiDialog-paperFullWidth:not(.MuiDialog-paperFullScreen)": {
            width: "calc(100% - 32px)",
          },
        },
      }),
      paperFullScreen: { borderRadius: 0 },
    },
  },
  MuiDialogActions: {
    styleOverrides: {
      // MUI does not wrap action rows; three Hebrew buttons overflow a 296px dialog.
      root: { flexWrap: "wrap", rowGap: 8 },
    },
  },
  MuiLinearProgress: {
    styleOverrides: {
      root: { borderRadius: 999, height: 6 },
      bar: { borderRadius: 999 },
    },
  },
  MuiTooltip: {
    styleOverrides: {
      tooltip: { borderRadius: 8, fontWeight: 500 },
    },
  },
  MuiAvatar: {
    styleOverrides: {
      root: { fontWeight: 700 },
    },
  },
  MuiRating: {
    defaultProps: {
      emptyLabelText: RATINGS_COPY.empty,
      getLabelText: (value: number) => ratingsStarLabel(value),
    },
  },
  MuiAutocomplete: {
    defaultProps: { ...AUTOCOMPLETE_COPY },
  },
};

// --- LIGHT THEME ---
const lightTheme = createTheme({
  direction: "rtl",
  // sx `borderRadius: n` is n times this. With 14, cards at 4-5 got 56-70px corners that cut into
  // their own content.
  shape: { borderRadius: 8 },
  shadows: softShadows as never,
  palette: {
    mode: "light",
    primary: {
      main: "#047857",
      light: "#34d399",
      dark: "#065f46",
      contrastText: "#ffffff",
    },
    secondary: {
      main: "#4f46e5",
      light: "#a5b4fc",
      dark: "#4338ca",
      contrastText: "#ffffff",
    },
    success: { main: "#047857", light: "#6ee7b7", dark: "#065f46" },
    warning: { main: "#f59e0b" },
    error: { main: "#dc2626" },
    background: {
      default: "#f6f8fa",
      paper: "#ffffff",
    },
    text: {
      primary: "#0f172a",
      secondary: "#475569",
    },
    divider: "rgba(15, 23, 42, 0.08)",
  },
  typography: typographyOptions,
  components: {
    ...componentOverrides,
    MuiCssBaseline: {
      styleOverrides: {
        body: {
          backgroundImage: [
            "radial-gradient(1200px 600px at 100% -10%, rgba(16,185,129,0.10), transparent 60%)",
            "radial-gradient(1000px 500px at -10% 0%, rgba(99,102,241,0.08), transparent 55%)",
            "linear-gradient(180deg, #ecfdf5 0%, #f6f8fa 420px)",
            "radial-gradient(rgba(15,23,42,0.045) 1px, transparent 1px)",
          ].join(", "),
          backgroundSize: "auto, auto, auto, 22px 22px",
          backgroundPosition: "top right, top left, top, top left",
          backgroundAttachment: "fixed",
          backgroundRepeat: "no-repeat, no-repeat, no-repeat, repeat",
        },
      },
    },
  },
});

// --- DARK THEME ---
const darkTheme = createTheme({
  direction: "rtl",
  // sx `borderRadius: n` is n times this. With 14, cards at 4-5 got 56-70px corners that cut into
  // their own content.
  shape: { borderRadius: 8 },
  shadows: softShadows as never,
  palette: {
    mode: "dark",
    primary: {
      main: "#34d399",
      light: "#6ee7b7",
      dark: "#10b981",
      contrastText: "#052e16",
    },
    secondary: {
      main: "#818cf8",
      light: "#a5b4fc",
      dark: "#6366f1",
      contrastText: "#0f172a",
    },
    success: { main: "#34d399", dark: "#10b981" },
    warning: { main: "#fbbf24" },
    error: { main: "#f87171" },
    background: {
      default: "#0b1220",
      paper: "#111a2c",
    },
    text: {
      primary: "#f1f5f9",
      secondary: "#94a3b8",
    },
    divider: "rgba(148, 163, 184, 0.14)",
  },
  typography: typographyOptions,
  components: {
    ...componentOverrides,
    MuiCssBaseline: {
      styleOverrides: {
        body: {
          backgroundImage: [
            "radial-gradient(1200px 600px at 100% -10%, rgba(52,211,153,0.12), transparent 60%)",
            "radial-gradient(1000px 500px at -10% 0%, rgba(129,140,248,0.10), transparent 55%)",
            "linear-gradient(180deg, #0c1a16 0%, #0b1220 420px)",
            "radial-gradient(rgba(255,255,255,0.035) 1px, transparent 1px)",
          ].join(", "),
          backgroundSize: "auto, auto, auto, 22px 22px",
          backgroundPosition: "top right, top left, top, top left",
          backgroundAttachment: "fixed",
          backgroundRepeat: "no-repeat, no-repeat, no-repeat, repeat",
        },
      },
    },
  },
});

export const getAppTheme = (mode: "light" | "dark") => {
  return mode === "light" ? lightTheme : darkTheme;
};
