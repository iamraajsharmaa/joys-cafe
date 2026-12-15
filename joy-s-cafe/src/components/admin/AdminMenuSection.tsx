import React from 'react';
import type { FoodCategory } from '../../types';
import {
  AdminMenuManagerSection,
  type MenuItemUpdatePayload,
} from '../AdminMenuManagerSection';
import {
  saveMenuCategoriesToRtdb,
  updateMenuItemInCategories,
} from '../../lib/firebaseRtdb';

interface AdminMenuSectionProps {
  categories: FoodCategory[];
  onCategoriesChange: (nextCategories: FoodCategory[]) => void;
}

export const AdminMenuSection: React.FC<AdminMenuSectionProps> = ({
  categories,
  onCategoriesChange,
}) => {
  const handleSaveItem = async (
    itemId: number,
    updates: MenuItemUpdatePayload,
  ) => {
    const updatedCategories = updateMenuItemInCategories(
      categories,
      itemId,
      updates,
    );
    onCategoriesChange(updatedCategories);
    await saveMenuCategoriesToRtdb(updatedCategories);
  };

  return (
    <div className="space-y-6">
      <AdminMenuManagerSection
        categories={categories}
        onSaveItem={handleSaveItem}
      />
    </div>
  );
};
