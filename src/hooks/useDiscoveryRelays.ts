import { useAppContext } from '@/hooks/useAppContext';
import { useLocalStorage } from '@/hooks/useLocalStorage';

const DEFAULT_RELAYS = [
  'wss://nos.lol',
  'wss://relay.damus.io',
];

export function useDiscoveryRelays() {
  const { config } = useAppContext();
  const userRelays = config.relayMetadata.relays.filter((r) => r.read).map((r) => r.url);
  const available = Array.from(new Set([...DEFAULT_RELAYS, ...userRelays]));

  const [selectedRelays, setSelectedRelays] = useLocalStorage<string[]>('pontpay-discovery-relays', available);
  const [customRelays, setCustomRelays] = useLocalStorage<string[]>('pontpay-discovery-custom-relays', []);

  const allRelays = Array.from(new Set([...selectedRelays, ...customRelays]));

  const toggleRelay = (url: string) => {
    setSelectedRelays((prev) =>
      prev.includes(url) ? prev.filter((r) => r !== url) : [...prev, url],
    );
  };

  const addCustomRelay = (url: string) => {
    const clean = url.trim();
    if (!clean) return;
    if (!clean.startsWith('wss://') && !clean.startsWith('ws://')) return;
    setCustomRelays((prev) => Array.from(new Set([...prev, clean])));
  };

  const removeCustomRelay = (url: string) => {
    setCustomRelays((prev) => prev.filter((r) => r !== url));
    setSelectedRelays((prev) => prev.filter((r) => r !== url));
  };

  return {
    available,
    selectedRelays: allRelays,
    toggleRelay,
    addCustomRelay,
    removeCustomRelay,
    customRelays,
  };
}
