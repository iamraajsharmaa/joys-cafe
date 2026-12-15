 import React, { useMemo, useState } from 'react';
import type { FoodCategory, FoodItem } from '../../types';
import { DEFAULT_GALLERY_IMAGES } from '../../lib/defaultCatalog';

export interface MenuItemUpdatePayload {
  name: string;
  price: number;
  imageUrl: string;
  description?: string;
  isAvailable?: boolean;
}

interface AdminMenuSectionProps {
  categories: FoodCategory[];
  onCategoriesChange: (nextCategories: FoodCategory[]) => void;
}

function updateItemInCategoryList(
  categories: FoodCategory[],
  itemId: number,
  updates: MenuItemUpdatePayload,
): FoodCategory[] {
  return (categories || []).map((cat) => ({
    ...cat,
    items: (cat.items || []).map((item) =>
      item.id === itemId
        ? {
            ...item,
            name: updates.name,
            price: updates.price,
            imageUrl: updates.imageUrl,
            description: updates.description ?? item.description,
            isAvailable: updates.isAvailable ?? item.isAvailable,
          }
        : item,
    ),
  }));
}

export const AdminMenuSection: React.FC<AdminMenuSectionProps> = ({
  categories,
  onCategoriesChange,
}) => {
  const [selectedCategorySlug, setSelectedCategorySlug] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [editingItemId, setEditingItemId] = useState<number | null>(null);
  const [draftName, setDraftName] = useState<string>('');
  const [draftPrice, setDraftPrice] = useState<string>('');
  const [draftImageUrl, setDraftImageUrl] = useState<string>('');
  const [draftDescription, setDraftDescription] = useState<string>('');
  const [draftAvailable, setDraftAvailable] = useState<boolean>(true);
  const [savingId, setSavingId] = useState<number | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');

  const allItems = useMemo(() => {
    const flat: Array<FoodItem & { categoryLabel: string }> = [];
    for (const cat of categories || []) {
      if (selectedCategorySlug !== 'all' && cat.slug !== selectedCategorySlug) continue;
      for (const item of cat.items || []) {
        const q = searchQuery.trim().toLowerCase();
        if (
          q &&
          !item.name.toLowerCase().includes(q) &&
          !cat.name.toLowerCase().includes(q)
        ) {
          continue;
        }
        flat.push({ ...item, categoryLabel: cat.name });
      }
    }
    return flat;
  }, [categories, selectedCategorySlug, searchQuery]);

  const startEditing = (item: FoodItem) => {
    setFeedbackMsg('');
    setErrorMsg('');
    setEditingItemId(item.id);
    setDraftName(item.name);
    setDraftPrice(String(item.price));
    setDraftImageUrl(item.imageUrl || '');
    setDraftDescription(item.description || '');
    setDraftAvailable(item.isAvailable !== false);
  };

  const cancelEditing = () => {
    setEditingItemId(null);
    setErrorMsg('');
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setErrorMsg('Please select a valid image file (JPG, PNG, WEBP).');
      return;
    }
    if (file.size > 900 * 1024) {
      setErrorMsg('Image size 900KB se kam rakhein ya /images/... path / image URL use karein.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setDraftImageUrl(reader.result);
        setErrorMsg('');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSave = async (item: FoodItem) => {
    const cleanName = draftName.trim();
    const numericPrice = Number(draftPrice);
    if (!cleanName) {
      setErrorMsg('Dish name khali nahi ho sakta.');
      return;
    }
    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
      setErrorMsg('Sahi price enter karein.');
      return;
    }

    setSavingId(item.id);
    setErrorMsg('');
    setFeedbackMsg('');
    try {
      const updates: MenuItemUpdatePayload = {
        name: cleanName,
        price: Math.round(numericPrice),
        imageUrl: draftImageUrl.trim(),
        description: draftDescription.trim(),
        isAvailable: draftAvailable,
      };
      const updatedCategories = updateItemInCategoryList(
        categories,
        item.id,
        updates,
      );
      onCategoriesChange(updatedCategories);
      setFeedbackMsg(`"${cleanName}" ka name aur photo update ho gaya.`);
      setEditingItemId(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Update save nahi ho paya.');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="space-y-5 rounded-2xl border border-amber-200/70 bg-white p-4 sm:p-6 shadow-sm">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg sm:text-xl font-bold text-stone-900">
            Menu Name & Photo Manager
          </h2>
          <p className="text-xs sm:text-sm text-stone-600">
            Kisi bhi dish ka naam, photo URL ya `/images/...` path, description, aur availability yahin se update karein.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Dish search karein..."
            className="rounded-lg border border-stone-300 px-3 py-2 text-sm text-stone-800 focus:border-amber-600 focus:outline-none"
          />
          <select
            value={selectedCategorySlug}
            onChange={(e) => setSelectedCategorySlug(e.target.value)}
            className="rounded-lg border border-stone-300 px-3 py-2 text-sm text-stone-800 bg-white focus:border-amber-600 focus:outline-none"
          >
            <option value="all">All Categories</option>
            {(categories || []).map((cat) => (
              <option key={cat.slug} value={cat.slug}>
                {cat.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {feedbackMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          {feedbackMsg}
        </div>
      )}

      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm font-medium text-red-800">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {allItems.map((item) => {
          const isEditing = editingItemId === item.id;
          return (
            <div
              key={item.id}
              className="rounded-xl border border-stone-200 bg-stone-50/60 p-3.5 flex flex-col gap-3"
            >
              <div className="flex items-start gap-3">
                <img
                  src={
                    isEditing
                      ? draftImageUrl || '/images/hero_joys_cafe_1796896818326.jpg'
                      : item.imageUrl || '/images/hero_joys_cafe_1796896818326.jpg'
                  }
                  alt={item.name}
                  className="h-20 w-20 rounded-lg object-cover border border-stone-200 bg-white shrink-0"
                />

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">
                      {item.categoryLabel}
                    </span>
                    <span className="text-sm font-bold text-stone-900">₹{item.price}</span>
                  </div>
                  <h3 className="text-base font-semibold text-stone-900 truncate">{item.name}</h3>
                  <p className="text-xs text-stone-500 truncate">
                    {item.imageUrl || 'No photo set'}
                  </p>

                  {!isEditing && (
                    <div className="mt-2.5 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => startEditing(item)}
                        className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 cursor-pointer"
                      >
                        Edit Name & Photo
                      </button>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          item.isAvailable !== false
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-stone-200 text-stone-700'
                        }`}
                      >
                        {item.isAvailable !== false ? 'Available' : 'Unavailable'}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {isEditing && (
                <div className="space-y-3 border-t border-stone-200 pt-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-stone-700 mb-1">
                        Dish Name
                      </label>
                      <input
                        type="text"
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        className="w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-stone-700 mb-1">
                        Price (₹)
                      </label>
                      <input
                        type="number"
                        value={draftPrice}
                        onChange={(e) => setDraftPrice(e.target.value)}
                        className="w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-900"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-stone-700 mb-1">
                      Description
                    </label>
                    <textarea
                      rows={2}
                      value={draftDescription}
                      onChange={(e) => setDraftDescription(e.target.value)}
                      className="w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-stone-700 mb-1">
                      Photo URL or Path (`/images/...` / `https://...`)
                    </label>
                    <input
                      type="text"
                      value={draftImageUrl}
                      onChange={(e) => setDraftImageUrl(e.target.value)}
                      placeholder="/images/dish_masala_dosa.jpg ya https://..."
                      className="w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-900"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 cursor-pointer hover:bg-stone-50">
                      <span>Upload Photo</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleFileUpload}
                        className="hidden"
                      />
                    </label>

                    <select
                      value=""
                      onChange={(e) => {
                        if (e.target.value) setDraftImageUrl(e.target.value);
                      }}
                      className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-700"
                    >
                      <option value="">Gallery Image Chunein...</option>
                      {DEFAULT_GALLERY_IMAGES.map((g) => (
                        <option key={g.id} value={g.imageUrl}>
                          {g.title}
                        </option>
                      ))}
                    </select>

                    <label className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-700">
                      <input
                        type="checkbox"
                        checked={draftAvailable}
                        onChange={(e) => setDraftAvailable(e.target.checked)}
                      />
                      Available
                    </label>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={cancelEditing}
                      className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-100 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={savingId === item.id}
                      onClick={() => handleSave(item)}
                      className="rounded-lg bg-amber-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-60 cursor-pointer"
                    >
                      {savingId === item.id ? 'Saving...' : 'Save Changes'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
