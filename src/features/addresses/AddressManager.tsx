import { useState, useEffect, useRef } from 'react';
import { listAddresses, createAddress, updateAddress, deleteAddress, setDefaultAddress, type SavedAddress, type NewAddress } from './addressRepository';
import { getSupabaseClient } from '../../lib/supabase/client';
import { useAuth } from '../auth/AuthContext';
import { AddressCard } from './AddressCard';
import { AddressForm } from './AddressForm';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { UiStatus } from '../../components/UiStatus';

type DeletionPhase = 'pending' | 'gone' | 'failed';

type Deletion = {
  id: string;
  index: number;
  opener: HTMLElement | null;
  phase: DeletionPhase;
};

// A focused element that gets removed or disabled sends the keyboard user to <body>, and asking
// for focus there is indistinguishable from having it, so every destination is checked first.
function focusControl(destination: HTMLElement | null): boolean {
  if (!destination?.isConnected) return false;
  if (destination instanceof HTMLButtonElement && destination.disabled) return false;
  destination.focus();
  return destination === document.activeElement;
}

function cardControl(card: Element | null | undefined, selector: string): HTMLElement | null {
  return card?.querySelector<HTMLElement>(selector) ?? null;
}

function findCard(surface: Element | null, addressId: string): Element | null {
  return surface?.querySelector(`[data-address-id="${addressId}"]`) ?? null;
}

export function AddressManager() {
  const { session, sessionGeneration = 0 } = useAuth();
  const currentUserId = session?.user?.id ?? null;
  const sessionKey = `${currentUserId ?? ''}:${sessionGeneration}`;
  const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);
  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  const [loading, setLoading] = useState(Boolean(currentUserId));
  const [editing, setEditing] = useState<SavedAddress | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<SavedAddress | null>(null);
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const reloadActive = useRef(true);
  const readGeneration = useRef(0);
  const retryInFlight = useRef(false);
  const busyRef = useRef(false);
  const sessionKeyRef = useRef({ userId: currentUserId, generation: sessionGeneration });

  if (prevSessionKey !== sessionKey) {
    setPrevSessionKey(sessionKey);
    setAddresses([]);
    setError(null);
    setEditing(null);
    setShowForm(false);
    setPendingDelete(null);
    setDeletion(null);
    setReloading(false);
    setLoading(Boolean(currentUserId));
  }

  function isCurrentSession(userId: string | null, sessionGen: number): boolean {
    return (
      sessionKeyRef.current.userId === userId &&
      sessionKeyRef.current.generation === sessionGen
    );
  }

  useEffect(() => {
    sessionKeyRef.current = { userId: currentUserId, generation: sessionGeneration };
    const generation = ++readGeneration.current;
    retryInFlight.current = false;

    if (!currentUserId) {
      return () => {
        readGeneration.current += 1;
      };
    }

    const userId = currentUserId;
    const sessionGen = sessionGeneration;
    let active = true;
    async function load() {
      try {
        const data = await listAddresses(getSupabaseClient(), userId);
        if (
          active &&
          reloadActive.current &&
          readGeneration.current === generation &&
          isCurrentSession(userId, sessionGen)
        ) {
          setAddresses(data);
        }
      } catch (err) {
        if (
          active &&
          reloadActive.current &&
          readGeneration.current === generation &&
          isCurrentSession(userId, sessionGen)
        ) {
          setError(err instanceof Error ? err.message : 'Failed to load addresses');
        }
      } finally {
        if (
          active &&
          reloadActive.current &&
          readGeneration.current === generation &&
          isCurrentSession(userId, sessionGen)
        ) {
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      active = false;
      readGeneration.current += 1;
    };
  }, [currentUserId, sessionGeneration]);

  // Guards every reload() result so state is never applied after unmount.
  useEffect(() => {
    reloadActive.current = true;
    return () => { reloadActive.current = false; };
  }, []);

  useEffect(() => {
    if (!deletion) return;
    if (deletion.phase === 'pending') {
      // The dialog unmounts and the card actions go inert in this same commit, so the browser has
      // already dropped focus to <body>; the heading holds the reader's place until the write ends.
      focusControl(heading.current);
      return;
    }
    const cards = surface.current ? [...surface.current.querySelectorAll('[data-address-id]')] : [];
    if (deletion.phase === 'gone') {
      // The row that took the deleted address's slot keeps the keyboard user in the same place.
      const survivor = cards[deletion.index] ?? cards[deletion.index - 1];
      if (!focusControl(cardControl(survivor, '.delete-btn'))) focusControl(heading.current);
      return;
    }
    const opener = deletion.opener?.isConnected ? deletion.opener : cardControl(findCard(surface.current, deletion.id), '.delete-btn');
    if (!focusControl(opener)) focusControl(heading.current);
  }, [deletion]);

  async function reload(expectedUserId?: string, expectedSessionGen?: number): Promise<boolean> {
    if (!reloadActive.current) return false;
    const userId = expectedUserId ?? sessionKeyRef.current.userId;
    const sessionGen = expectedSessionGen ?? sessionKeyRef.current.generation;
    if (!userId || !isCurrentSession(userId, sessionGen)) return false;
    const generation = ++readGeneration.current;
    setReloading(true);
    try {
      const data = await listAddresses(getSupabaseClient(), userId);
      if (!reloadActive.current) return false;
      if (!isCurrentSession(userId, sessionGen)) return false;
      if (readGeneration.current !== generation) return false;
      setError(null);
      setAddresses(data);
      return true;
    } catch (err) {
      if (!reloadActive.current) return false;
      if (!isCurrentSession(userId, sessionGen)) return false;
      if (readGeneration.current !== generation) return false;
      setError(err instanceof Error ? err.message : 'Failed to load addresses');
      return false;
    } finally {
      // Only the latest read may clear the busy flag; an older read's finally
      // cannot prematurely re-enable Retry while a newer read is pending.
      if (readGeneration.current === generation && reloadActive.current) {
        setReloading(false);
      }
    }
  }

  async function handleRetry(): Promise<void> {
    if (retryInFlight.current || busyRef.current || !reloadActive.current) return;
    const userId = sessionKeyRef.current.userId;
    const sessionGen = sessionKeyRef.current.generation;
    if (!userId) return;
    retryInFlight.current = true;
    try {
      const ok = await reload(userId, sessionGen);
      // Restore focus to a stable destination only when recovery
      // succeeded, the component is still mounted, the session is still
      // current, and the shopper has not moved focus elsewhere.
      const active = document.activeElement;
      if (
        ok &&
        reloadActive.current &&
        isCurrentSession(userId, sessionGen) &&
        (active === document.body || active === null || active === retryButton.current)
      ) {
        heading.current?.focus();
      }
    } finally {
      retryInFlight.current = false;
    }
  }

  async function mutate(
    operation: (userId: string, sessionGen: number) => Promise<void>,
    fallback: string
  ) {
    const userId = sessionKeyRef.current.userId;
    const sessionGen = sessionKeyRef.current.generation;
    if (busyRef.current || !userId) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await operation(userId, sessionGen);
    } catch (err) {
      if (reloadActive.current && isCurrentSession(userId, sessionGen)) {
        setError(err instanceof Error ? err.message : fallback);
      }
    } finally {
      busyRef.current = false;
      if (reloadActive.current) {
        setBusy(false);
      }
    }
  }

  function handleCreate(address: NewAddress) {
    return mutate(async (userId, sessionGen) => {
      await createAddress(getSupabaseClient(), userId, address);
      if (!isCurrentSession(userId, sessionGen)) return;
      await reload(userId, sessionGen);
      if (!isCurrentSession(userId, sessionGen)) return;
      setShowForm(false);
    }, 'Failed to save address');
  }

  function handleUpdate(addressId: string, updates: Partial<NewAddress>) {
    return mutate(async (userId, sessionGen) => {
      await updateAddress(getSupabaseClient(), addressId, userId, updates);
      if (!isCurrentSession(userId, sessionGen)) return;
      await reload(userId, sessionGen);
      if (!isCurrentSession(userId, sessionGen)) return;
      setEditing(null);
    }, 'Failed to update address');
  }

  async function handleDelete(addressId: string) {
    let removed = false;
    await mutate(async (userId, sessionGen) => {
      await deleteAddress(getSupabaseClient(), addressId, userId);
      if (!isCurrentSession(userId, sessionGen)) return;
      await reload(userId, sessionGen);
      if (!isCurrentSession(userId, sessionGen)) return;
      removed = true;
    }, 'Failed to delete address');
    return removed;
  }

  function handleSetDefault(addressId: string) {
    return mutate(async (userId, sessionGen) => {
      await setDefaultAddress(getSupabaseClient(), addressId, userId);
      if (!isCurrentSession(userId, sessionGen)) return;
      await reload(userId, sessionGen);
    }, 'Failed to set default address');
  }

  function confirmDelete() {
    const address = pendingDelete;
    setPendingDelete(null);
    if (!address) return;
    const capturedUserId = currentUserId;
    const capturedSessionGen = sessionGeneration;
    setDeletion({
      id: address.id,
      index: addresses.findIndex(item => item.id === address.id),
      opener: cardControl(findCard(surface.current, address.id), '.delete-btn'),
      phase: 'pending',
    });
    // mutate() swallows the failure into `error`, so the resolved value is what distinguishes
    // a deleted row from one the shopper can retry.
    void handleDelete(address.id).then(removed => {
      if (!reloadActive.current || !isCurrentSession(capturedUserId, capturedSessionGen)) return;
      setDeletion(current => current && current.id === address.id ? { ...current, phase: removed ? 'gone' : 'failed' } : current);
    });
  }

  if (loading) {
    return <UiStatus kind="loading" className="address-manager">Loading addresses…</UiStatus>;
  }

  return (
    <div ref={surface} className="address-manager" aria-busy={busy || undefined}>
      <h2 ref={heading} tabIndex={-1}>Saved Addresses</h2>
      {!error && (
        <p className="address-count" aria-live="polite">{addresses.length} of 5 addresses used</p>
      )}
      
      {error && (
        <div role="alert" className="address-error">
          {error}
          <button
            ref={retryButton}
            type="button"
            disabled={reloading || busy}
            aria-busy={reloading || undefined}
            onClick={() => { void handleRetry(); }}
          >
            Retry
          </button>
        </div>
      )}

      {!error && addresses.length < 5 && !showForm && !editing && (
        <button 
          type="button"
          className="add-address-btn"
          onClick={() => setShowForm(true)}
        >
          Add New Address
        </button>
      )}

      {showForm && (
        <AddressForm
          busy={busy}
          onSubmit={handleCreate}
          onCancel={() => setShowForm(false)}
        />
      )}

      <div className="address-list" role="list">
        {addresses.map(address => (
          <AddressCard
            key={address.id}
            address={address}
            busy={busy}
            onEdit={() => setEditing(address)}
            onDelete={() => setPendingDelete(address)}
            onSetDefault={() => handleSetDefault(address.id)}
          />
        ))}
      </div>

      {editing && (
        <AddressForm
          key={editing.id}
          address={editing}
          busy={busy}
          onSubmit={(updates) => handleUpdate(editing.id, updates)}
          onCancel={() => setEditing(null)}
        />
      )}

      {pendingDelete && (
        <ConfirmDialog
          title="Delete this address?"
          description={`“${pendingDelete.label}” will be removed from your saved addresses.`}
          confirmLabel="Delete address"
          onCancel={() => setPendingDelete(null)}
          onConfirm={confirmDelete}
        />
      )}

      {!error && addresses.length === 0 && !showForm && (
        <p className="no-addresses">No saved addresses yet. Add one to speed up checkout.</p>
      )}
    </div>
  );
}
