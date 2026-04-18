import axios from 'axios'
import dotenv from 'dotenv'

dotenv.config()

const rawDomain = process.env.SHOPIFY_STORE_DOMAIN || ''
const cleanDomain = rawDomain.replace(/^https?:\/\//, '').replace(/\/$/, '')
const apiVersion = process.env.SHOPIFY_API_VERSION || '2026-01'

const BASE_URL = `https://${cleanDomain}/admin/api/${apiVersion}/graphql.json`

const HEADERS = {
    'X-Shopify-Access-Token': process.env.SHOPIFY_ADMIN_ACCESS_TOKEN,
    'Content-Type': 'application/json'
}

/**
 * Format an ID as a Shopify GraphQL ID if it's currently numeric
 */
function formatGid(id, type) {
    if (!id) return null
    return id.includes('gid://') ? id : `gid://shopify/${type}/${id}`
}

/**
 * Validates and updates a Shopify Variant Price based on DB record parameters.
 * @param {Object} record - The database record object payload
 * @returns {Object} { status, error, synced_price } 
 */
/**
 * Fetches current data for a Shopify product/variant, including auto-discovery.
 * @param {string} shopify_product_id - The numeric or GID product ID
 * @param {string} shopify_variant_id - The numeric or GID variant ID
 * @returns {Object} { status, error, variantData, variantId, productId, discoveredVariantId }
 */
export async function getShopifyVariantData(shopify_product_id, shopify_variant_id) {
    const productId = formatGid(shopify_product_id, 'Product')
    let variantId = formatGid(shopify_variant_id, 'ProductVariant')
    let discoveredVariantId = null

    // 1. Auto-discover variant if Product ID is present but Variant ID is missing
    if (productId && !variantId) {
        console.log(`[Discover] \u{1F50D} Variant missing. Looking up first variant for product: ${productId}`)
        try {
            const discoverQuery = await axios.post(
                BASE_URL,
                {
                    query: `
                    query GetFirstVariant($id: ID!) {
                        product(id: $id) {
                            variants(first: 1) {
                                edges {
                                    node {
                                        id
                                    }
                                }
                            }
                        }
                    }`,
                    variables: { id: productId }
                },
                { headers: HEADERS }
            )

            const fetchedVariantId = discoverQuery.data?.data?.product?.variants?.edges?.[0]?.node?.id

            if (fetchedVariantId) {
                console.log(`[Discover] \u{2705} Auto-discovered Variant ID: ${fetchedVariantId}`)
                variantId = fetchedVariantId
                discoveredVariantId = fetchedVariantId
            } else {
                console.error(`[Discover] \u{274C} Failed to find any variants for product ${productId}`)
                return {
                    status: 'mapping_broken',
                    error: `Product ${productId} has no variants or is invalid.`
                }
            }
        } catch (error) {
            console.error(`[Discover] \u{274C} Request failed: ${error.message}`)
            return {
                status: 'sync_failed',
                error: `Auto-discovery HTTP/Network Error: ${error.message}`
            }
        }
    }

    // 2. Validate both IDs exist
    if (!productId || !variantId) {
        return {
            status: 'mapping_missing',
            error: 'Missing shopify_product_id or shopify_variant_id'
        }
    }

    // 3. Validate existence and fetch current details
    try {
        const validateQuery = await axios.post(
            BASE_URL,
            {
                query: `
                query ValidateVariant($id: ID!) {
                  productVariant(id: $id) {
                    id
                    title
                    sku
                    price
                    product {
                      id
                      title
                    }
                  }
                }`,
                variables: { id: variantId }
            },
            { headers: HEADERS }
        )

        const variantData = validateQuery.data?.data?.productVariant

        if (variantData === null || validateQuery.data?.errors) {
            console.error(`[Validate] \u{274C} Variant ${variantId} not found in Shopify or invalid.`)
            return {
                status: 'mapping_broken',
                error: 'Stored Shopify variant ID is invalid, deleted, stale, or belongs to another shop'
            }
        }

        if (variantData.product.id !== productId) {
            console.error(`[Validate] \u{274C} Parent product mismatch.`)
            return {
                status: 'mapping_broken',
                error: "Stored product ID does not match the variant's actual parent product"
            }
        }

        return {
            status: 'success',
            variantData,
            variantId,
            productId,
            discoveredVariantId
        }
    } catch (error) {
        console.error(`[Validate] \u{274C} HTTP Request failed: ${error.message}`)
        return {
            status: 'sync_failed',
            error: `Validation HTTP/Network Error: ${error.message}`
        }
    }
}

/**
 * Validates and updates a Shopify Variant Price based on DB record parameters.
 * @param {Object} record - The database record object payload
 * @returns {Object} { status, error, synced_price } 
 */
export async function syncShopifyPrice(record) {
    const {
        shopify_product_id,
        shopify_variant_id,
        scraped_price
    } = record

    console.log(`\n[Sync] Started sync for shop domain: ${cleanDomain}`)

    const info = await getShopifyVariantData(shopify_product_id, shopify_variant_id)
    if (info.status !== 'success') return info

    const { variantData, variantId, productId, discoveredVariantId } = info
    const previousPrice = variantData.price

    // 3. Perform the bulk update mutation
    try {
        const updateResponse = await axios.post(
            BASE_URL,
            {
                query: `
                mutation UpdateVariantPrices($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
                  productVariantsBulkUpdate(productId: $productId, variants: $variants) {
                    product {
                      id
                      title
                    }
                    productVariants {
                      id
                      price
                    }
                    userErrors {
                      field
                      message
                    }
                  }
                }`,
                variables: {
                    productId: productId,
                    variants: [
                        {
                            id: variantId,
                            price: scraped_price.toString()
                        }
                    ]
                }
            },
            { headers: HEADERS }
        )

        const result = updateResponse.data

        if (result.errors) {
            const errStr = JSON.stringify(result.errors)
            console.error('[Update] \u{274C} Shopify GraphQL Errors:', errStr)
            return { status: 'sync_failed', error: errStr }
        }

        const bulkUpdate = result.data?.productVariantsBulkUpdate

        if (!bulkUpdate) {
            return { status: 'sync_failed', error: 'Missing productVariantsBulkUpdate in response' }
        }

        if (bulkUpdate.userErrors && bulkUpdate.userErrors.length > 0) {
            const errStr = JSON.stringify(bulkUpdate.userErrors)
            return { status: 'sync_failed', error: errStr }
        }

        const updatedVariant = bulkUpdate.productVariants[0]
        console.log(`[Update] \u{2705} Successfully synced price to $${updatedVariant.price} for product: ${bulkUpdate.product?.title}`)

        return {
            status: 'synced',
            synced_price: updatedVariant.price,
            previous_price: previousPrice,
            discovered_variant_id: discoveredVariantId,
            error: null
        }

    } catch (error) {
        console.error(`[Update] \u{274C} HTTP Request failed: ${error.message}`)
        return {
            status: 'sync_failed',
            error: `Update HTTP/Network Error: ${error.message}`
        }
    }
}