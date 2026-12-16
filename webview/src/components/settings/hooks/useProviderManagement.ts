import { useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProviderConfig } from '../../../types/provider';
import { useProviderWrite } from '../../../hooks/useProviderWrite';
import { syncActiveProviderModelMapping } from '../../../utils/claudeModelMapping';

const sendToJava = (message: string) => {
  if (window.sendToJava) {
    window.sendToJava(message);
  }
  // Silently ignore when sendToJava is unavailable to avoid log pollution in production
};

export interface ProviderDialogState {
  isOpen: boolean;
  provider: ProviderConfig | null;
}

export interface DeleteConfirmState {
  isOpen: boolean;
  provider: ProviderConfig | null;
}

export interface UseProviderManagementOptions {
  onError?: (message: string) => void;
  onSuccess?: (message: string) => void;
}

export function useProviderManagement(options: UseProviderManagementOptions = {}) {
  const { t } = useTranslation();
  const { onError, onSuccess } = options;

  // Provider list state
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [loading, setLoading] = useState(false);
  const write = useProviderWrite('claude', setLoading, onError);

  // Provider dialog state
  const [providerDialog, setProviderDialog] = useState<ProviderDialogState>({
    isOpen: false,
    provider: null,
  });

  // Delete confirmation dialog state
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState>({
    isOpen: false,
    provider: null,
  });

  // Load provider list
  const loadProviders = useCallback(() => {
    setLoading(true);
    sendToJava('get_providers:');
  }, []);

  // Update provider list (used by window callback)
  const updateProviders = useCallback(
    (providersList: ProviderConfig[]) => {
      setProviders(providersList);
      syncActiveProviderModelMapping(providersList.find((p) => p.isActive));
      setLoading(false);
    },
    []
  );

  // Update active provider (used by window callback)
  const updateActiveProvider = useCallback(
    (activeProvider: ProviderConfig) => {
      if (activeProvider) {
        setProviders((prev) =>
          prev.map((p) => ({ ...p, isActive: p.id === activeProvider.id }))
        );
        syncActiveProviderModelMapping(activeProvider);
      }
    },
    []
  );

  // Open edit dialog
  const handleEditProvider = useCallback((provider: ProviderConfig) => {
    setProviderDialog({ isOpen: true, provider });
  }, []);

  // Open add dialog
  const handleAddProvider = useCallback(() => {
    setProviderDialog({ isOpen: true, provider: null });
  }, []);

  // Close dialog
  const handleCloseProviderDialog = useCallback(() => {
    setProviderDialog({ isOpen: false, provider: null });
  }, []);

  // Save provider
  const handleSaveProvider = useCallback(
    (data: {
      providerName: string;
      remark: string;
      apiKey: string;
      apiUrl: string;
      jsonConfig: string;
    }) => {
      if (!data.providerName) {
        onError?.(t('toast.pleaseEnterProviderName'));
        return false;
      }

      let parsedConfig: unknown;
      try {
        parsedConfig = JSON.parse(data.jsonConfig || '{}');
      } catch (e) {
        onError?.(t('toast.invalidJsonConfig'));
        return false;
      }

      const updates = {
        name: data.providerName,
        remark: data.remark,
        websiteUrl: null,
        settingsConfig: parsedConfig,
      };

      const existing = providerDialog.provider;
      const payload = existing
        ? { id: existing.id, updates }
        : { id: crypto.randomUUID(), ...updates };
      return write(existing ? 'update_provider' : 'add_provider', payload, () => {
        setProviderDialog({ isOpen: false, provider: null });
        onSuccess?.(t(existing ? 'toast.providerUpdated' : 'toast.providerAdded'));
      });
    },
    [providerDialog.provider, write, onError, onSuccess, t]
  );

  const handleSwitchProvider = useCallback((id: string) => {
    write('switch_provider', { id });
  }, [write]);

  // Delete provider
  const handleDeleteProvider = useCallback((provider: ProviderConfig) => {
    setDeleteConfirm({ isOpen: true, provider });
  }, []);

  // Confirm deletion
  const confirmDeleteProvider = useCallback(() => {
    const provider = deleteConfirm.provider;
    if (!provider) return;

    write('delete_provider', { id: provider.id }, () => {
      onSuccess?.(t('toast.providerDeleted'));
      setDeleteConfirm({ isOpen: false, provider: null });
    });
  }, [deleteConfirm.provider, write, onSuccess, t]);

  // Cancel deletion
  const cancelDeleteProvider = useCallback(() => {
    setDeleteConfirm({ isOpen: false, provider: null });
  }, []);

  return {
    // State
    providers,
    loading,
    providerDialog,
    deleteConfirm,

    // Methods
    loadProviders,
    updateProviders,
    updateActiveProvider,
    handleEditProvider,
    handleAddProvider,
    handleCloseProviderDialog,
    handleSaveProvider,
    handleSwitchProvider,
    handleDeleteProvider,
    confirmDeleteProvider,
    cancelDeleteProvider,
    syncActiveProviderModelMapping,

    // Setter (for external loading state control)
    setLoading,
  };
}

export type UseProviderManagementReturn = ReturnType<typeof useProviderManagement>;
