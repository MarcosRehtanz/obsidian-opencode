import * as os from "os";
import { Notice, Platform, setIcon } from "obsidian";
import { t } from "./i18n";
import { ownBinDir, windowsDownloadUrl } from "./platform";

/** Instalador oficial de OpenCode 2 para Linux y macOS: lo deja en `~/.opencode/bin`. */
const INSTALL_COMMAND = "curl -fsSL https://opencode.ai/v2/install | bash";
const DOWNLOAD_URL = "https://opencode.ai/download";

export interface SetupGuideOptions {
  /** Ruta puesta a mano en los ajustes, si hay una. */
  customPath: string;
  /** Vuelve a buscar OpenCode. Devuelve si lo encontró. */
  onRetry: () => Promise<boolean>;
  onOpenSettings: () => void;
}

/** Texto para pegar en otro lado, con su botón de copiar. */
function copyRow(parent: HTMLElement, text: string): void {
  const row = parent.createDiv({ cls: "opencode-setup-command" });
  row.createEl("code", { text });
  const copy = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Copy") } });
  setIcon(copy, "copy");
  copy.addEventListener("click", () => {
    void navigator.clipboard.writeText(text);
    new Notice(t("Copied."));
  });
}

/** Qué hacer cuando OpenCode no está instalado, pensado para quien no programa. */
export function renderSetupGuide(parent: HTMLElement, options: SetupGuideOptions): void {
  const { customPath, onRetry, onOpenSettings } = options;
  const root = parent.createDiv({ cls: "opencode-setup" });
  setIcon(root.createDiv({ cls: "opencode-empty-badge" }), "download");
  root.createEl("h4", {
    cls: "opencode-empty-title",
    text: customPath ? t("OpenCode wasn't found") : t("Install OpenCode to get started"),
  });
  root.createEl("p", {
    text: customPath
      ? t("There's nothing at {0}. Correct the path in the plugin settings, or leave it empty and install OpenCode.", customPath)
      : t("This plugin works with OpenCode, a separate program that runs on your computer. It includes free models you can use without an account."),
  });

  const steps = root.createEl("ol");
  if (Platform.isWin) {
    const download = steps.createEl("li");
    download.createEl("a", {
      cls: "external-link",
      href: windowsDownloadUrl(),
      text: t("Download OpenCode for Windows"),
    });
    copyRow(
      steps.createEl("li", {
        text: t("Right-click the downloaded file, select “Extract All…” and paste this folder as the destination:"),
      }),
      ownBinDir(os.homedir()),
    );
  } else {
    steps.createEl("li", { text: t("Open the Terminal app on your computer.") });
    copyRow(steps.createEl("li", { text: t("Paste this command and press Enter:") }), INSTALL_COMMAND);
  }
  steps.createEl("li", { text: t("When it finishes, come back here and select “Try again”.") });

  const actions = root.createDiv({ cls: "opencode-setup-actions" });
  const retry = actions.createEl("button", { cls: "mod-cta", text: t("Try again") });
  retry.addEventListener("click", () => {
    retry.disabled = true;
    retry.setText(t("Looking for OpenCode…"));
    void onRetry().then((found) => {
      if (!found) new Notice(t("OpenCode still can't be found."));
    });
  });
  const settings = actions.createEl("button", { text: t("Set its path") });
  settings.addEventListener("click", onOpenSettings);
  actions.createEl("a", { cls: "external-link", href: DOWNLOAD_URL, text: t("OpenCode website") });

  root.createEl("p", {
    cls: "opencode-setup-note",
    text: Platform.isWin
      ? t("This is the official download from opencode.ai. The plugin doesn't install anything by itself.")
      : t("This is the official command from opencode.ai. The plugin doesn't install anything by itself."),
  });
}
