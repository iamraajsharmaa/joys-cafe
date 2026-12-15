import React from 'react';
import type { FoodCategory } from '../../types';
import {
  AdminMenuManagerSection,
  type MenuItemUpdatePayload,
} from '../AdminMenuManagerSection';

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
    const nextCategories = (categories || []).map((cat) => ({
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
    onCategoriesChange(nextCategories);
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
