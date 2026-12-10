// Public catalogue filters. Fabric records are loaded from MongoDB through the API.
// "category" = main group (Fabric Type in admin), "sub" in the URL = Design / Pattern in admin (Cotton, Stripes, ...).
export const FABRIC_CATEGORIES = ['All', 'Greige', 'Yarn Dyed', 'Dobby / Schiffli/Jacquard', 'Dyed', 'Printed']

// Fabric Subcategory options per Fabric Type. Keep in sync with the nav dropdowns in siteData.js
// (the website filters with ?category=<Fabric Type>&sub=<Subcategory>, matched against product.subcategory).
export const FABRIC_SUBCATEGORIES = {
  Greige: ['Cotton', 'Linen', 'Rayon'],
  'Yarn Dyed': ['Stripes', 'Checks', 'Printed'],
  'Dobby / Schiffli/Jacquard': ['Dobby', 'Schiffli', 'Jacquard'],
  Dyed: ['Cotton', 'Rayon', 'Linen'],
  Printed: ['Cotton', 'Rayon', 'Linen'],

}
