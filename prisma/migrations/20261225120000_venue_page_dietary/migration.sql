-- AlterTable
ALTER TABLE "venues" ADD COLUMN     "about" TEXT,
ADD COLUMN     "cuisine" TEXT;

-- AlterTable
ALTER TABLE "supper_tables" ADD COLUMN     "dietary" "DietaryPreference";

-- AlterTable
ALTER TABLE "meetups" ADD COLUMN     "dietary" "DietaryPreference",
ADD COLUMN     "menuCourses" TEXT[] DEFAULT ARRAY[]::TEXT[];

