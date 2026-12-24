// Gives the alerts from the live scan and keeps their history (scanner
// roadmap, phase 8). The rules are in intradayAlerts.ts.
//
// - It hears the passes of the live scan from the start of the app, so alerts
//   come when the Scanner is closed too.
// - Settings and history are read once, when they are first needed, and are
//   then held here. They are saved under a name of their own in the profile's
//   settings file.
// - Other parts of the app write that whole file from a copy they read a moment
//   before. The Scanner does so shortly after a feed's save, just when alerts
//   come. So each save is heard here, and what two saves at the same time took
//   from each other is put back.
// - An alert is given first and saved after. A slow disk does not delay it.

import { create } from 'zustand';
import {
  addIntradayAlerts,
  DEFAULT_INTRADAY_ALERT_SETTINGS,
  intradayAlertKey,
  intradayAlertMessage,
  newsOfPass,
  NEW_LIVE_SCAN_WATCH,
  normalizeIntradayAlertHistory,
  normalizeIntradayAlertSettings,
  symbolKey,
  wantedMatches,
  type IntradayAlert,
  type IntradayAlertSettings,
  type LiveScanWatch,
} from '@/features/alerts/intradayAlerts';
import {
  getPluginScopedConfiguration,
  readAppSettings,
  setPluginScopedConfiguration,
  subscribeAppSettingsChanges,
  updateAppSettings,
  type AppSettings,
} from '@/features/app/appSettingsService';
import type { DesktopApi, LiveScanUpdate, Watchlist } from '@/platform';
import type { ToastOptions, ToastType } from '@/store/chartStoreTypes';

/** The name of the settings and the history in the profile's settings file. */
export const INTRADAY_ALERTS_CONFIG_ID = 'eod.intradayAlerts';
/** Opens the history. Run by the button of the toast. */
export const OPEN_INTRADAY_ALERTS_COMMAND = 'menu:openIntradayAlerts';

export interface IntradayAlertStore {
  /** False until the saved settings and history were read. */
  loaded: boolean;
  settings: IntradayAlertSettings;
  /** Newest first. */
  history: readonly IntradayAlert[];
  /** Why the settings and the history could not be read or saved. */
  error: string | null;
  /** The Intraday section shows the alerts, and not a scan. */
  viewOpen: boolean;
}

export const EMPTY_INTRADAY_ALERTS: IntradayAlertStore = {
  loaded: false,
  settings: DEFAULT_INTRADAY_ALERT_SETTINGS,
  history: [],
  error: null,
  viewOpen: false,
};

export const useIntradayAlertStore = create<IntradayAlertStore>(() => EMPTY_INTRADAY_ALERTS);

export interface IntradayAlertConnections {
  api: Pick<DesktopApi, 'onLiveScanUpdate'>;
  addToast: (message: string, type?: ToastType, title?: string, options?: ToastOptions) => void;
  /** The open database and its watchlists. */
  watchlists: () => { databasePath: string | null; watchlists: readonly Watchlist[] };
  /** The market time zone of an exchange name, in minutes ahead of UTC. */
  marketOffsetOf: (exchange: string) => number;
  playSound: () => void;
}

const { getState, setState } = useIntradayAlertStore;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let reading: Promise<boolean> | null = null;

/** Reads the saved settings and history once. False when they could not be read; the next call tries again. */
export function loadIntradayAlerts(): Promise<boolean> {
  reading ??= readAppSettings().then(
    (saved) => {
      const bag = getPluginScopedConfiguration(saved.pluginConfigurations, INTRADAY_ALERTS_CONFIG_ID);
      setState({
        loaded: true,
        settings: normalizeIntradayAlertSettings(bag.settings),
        history: normalizeIntradayAlertHistory(bag.history, Date.now()),
        error: null,
      });
      return true;
    },
    (error: unknown) => {
      reading = null;
      setState({ error: `The alerts could not be read: ${messageOf(error)}` });
      return false;
    },
  );
  return reading;
}

/** Whether these settings hold the alerts and the choices that are held here. */
function holdsOurs(saved: AppSettings): boolean {
  const bag = getPluginScopedConfiguration(saved.pluginConfigurations, INTRADAY_ALERTS_CONFIG_ID);
  const textOf = (settings: IntradayAlertSettings, history: readonly IntradayAlert[]) =>
    JSON.stringify([settings, history.map((alert) => [intradayAlertKey(alert), alert.withdrawn === true])]);
  const { settings, history } = getState();
  // Read as at the start, so that the order of the saved fields does not count. No alert is too old at time 0.
  return textOf(normalizeIntradayAlertSettings(bag.settings), normalizeIntradayAlertHistory(bag.history, 0))
    === textOf(normalizeIntradayAlertSettings(settings), history);
}

/** What another part of the app saved, from a copy it had read before the newest alerts were saved. */
let savedWithoutOurs: AppSettings | null = null;

function hearSavedSettings(saved: AppSettings): void {
  if (!getState().loaded || holdsOurs(saved)) return;
  savedWithoutOurs = saved;
  void save();
}

async function save(): Promise<void> {
  try {
    await updateAppSettings((latest) => {
      // Our own save can have replaced that one, so its settings are the ones to go on from.
      const base = savedWithoutOurs ?? latest;
      if (base === latest && holdsOurs(latest)) return latest;
      savedWithoutOurs = null;
      const { settings, history } = getState();
      return {
        ...base,
        pluginConfigurations: setPluginScopedConfiguration(base.pluginConfigurations, INTRADAY_ALERTS_CONFIG_ID, {
          settings,
          history,
        }),
      };
    });
    setState({ error: null });
  } catch (error) {
    setState({ error: `The alerts could not be saved: ${messageOf(error)}` });
  }
}

/** Changes what gives an alert. It counts from the next pass of the live scan. */
export async function changeIntradayAlertSettings(part: Partial<IntradayAlertSettings>): Promise<void> {
  if (!getState().loaded) return;
  setState(({ settings }) => ({ settings: { ...settings, ...part } }));
  await save();
}

/** Empties the history. The app then no longer knows what was given. */
export async function clearIntradayAlerts(): Promise<void> {
  if (!getState().loaded) return;
  setState({ history: [] });
  await save();
}

export function setIntradayAlertsView(viewOpen: boolean): void {
  setState({ viewOpen });
}

let connections: IntradayAlertConnections | null = null;
let watch: LiveScanWatch = NEW_LIVE_SCAN_WATCH;
/** The symbols of the chosen watchlists, as they were when their database was last open. */
let listed: { databasePath: string; ids: string; symbols: ReadonlySet<string> } | null = null;

/** The symbols that give alerts. Null is every symbol of the feed. */
function chosenSymbols(settings: IntradayAlertSettings, connected: IntradayAlertConnections): ReadonlySet<string> | null {
  if (settings.symbols === 'feed') return null;
  const { databasePath, watchlists } = connected.watchlists();
  const ids = settings.watchlistIds.join();
  if (databasePath !== null && databasePath === settings.watchlistDatabase) {
    const symbols = watchlists
      .filter((watchlist) => settings.watchlistIds.includes(watchlist.id))
      .flatMap((watchlist) => watchlist.items.map(symbolKey));
    listed = { databasePath, ids, symbols: new Set(symbols) };
  }
  // A live scan goes on when another database is opened.
  return listed && listed.databasePath === settings.watchlistDatabase && listed.ids === ids ? listed.symbols : new Set();
}

async function hearPass(update: LiveScanUpdate): Promise<void> {
  // Every pass counts here, also while the settings are still being read.
  const pass = newsOfPass(watch, update);
  watch = pass.watch;
  if (!(await loadIntradayAlerts()) || !connections) return;
  const { settings, history } = getState();
  const wanted = wantedMatches(settings, chosenSymbols(settings, connections), pass.news);
  const next = addIntradayAlerts(history, wanted, update, Date.now());
  if (next.history === history) return;
  setState({ history: next.history });
  if (next.given.length > 0) {
    const { title, message } = intradayAlertMessage(next.given, connections.marketOffsetOf);
    connections.addToast(message, 'info', title, { action: { label: 'Show alerts', commandId: OPEN_INTRADAY_ALERTS_COMMAND } });
    if (settings.sound) connections.playSound();
  }
  const failedBefore = getState().error !== null;
  await save();
  const { error } = getState();
  if (error && !failedBefore) connections.addToast(error, 'error', 'Intraday alerts');
}

/** Hears the live scan from now on. Called once, when the app starts. */
export function connectIntradayAlerts(connected: IntradayAlertConnections): void {
  const isNew = connections?.api !== connected.api;
  connections = connected;
  if (!isNew) return;
  connected.api.onLiveScanUpdate((update) => void hearPass(update));
  subscribeAppSettingsChanges(hearSavedSettings);
}

let audio: AudioContext | null = null;

/** One short tone. A PC without sound, or a page nobody has clicked in yet, stays silent. */
export function playIntradayAlertSound(): void {
  try {
    audio ??= new AudioContext();
    void audio.resume().catch(() => undefined);
    const start = audio.currentTime;
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.frequency.value = 880;
    // Rises and falls softly, so that it does not click.
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(0.2, start + 0.02);
    volume.gain.linearRampToValueAtTime(0, start + 0.3);
    tone.connect(volume).connect(audio.destination);
    tone.start(start);
    tone.stop(start + 0.3);
  } catch {
    // The toast and the history are there.
  }
}
