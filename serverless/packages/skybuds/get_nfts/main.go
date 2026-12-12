package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"time"
)

// Alchemy returns at most 100 NFTs per page when metadata is included.
// SkyBuds caps supply at 1000, so 10 pages; the extra headroom only guards
// against a pageKey that never ends.
const (
	pageLimit = 100
	maxPages  = 20
)

// Event represents the incoming event structure
type Event struct {
	Chain string `json:"chain"`
}

// AlchemyResponse represents one page of getNFTsForContract
type AlchemyResponse struct {
	NFTs    []AlchemyNFT `json:"nfts"`
	PageKey *string      `json:"pageKey"`
}

// AlchemyNFT represents an NFT object from Alchemy
type AlchemyNFT struct {
	TokenID string      `json:"tokenId"`
	Raw     AlchemyRaw  `json:"raw"`
	Mint    AlchemyMint `json:"mint"`
}

// AlchemyMint is Alchemy's per-NFT mint info. Any field can be null (for
// SkyBuds getNFTsForContract returns all of them null as of 2026-12).
type AlchemyMint struct {
	BlockNumber *int64  `json:"blockNumber"`
	Timestamp   *string `json:"timestamp"`
}

// AlchemyRaw represents the raw data including metadata
type AlchemyRaw struct {
	TokenURI string                 `json:"tokenUri"`
	Metadata map[string]interface{} `json:"metadata"` // Using map to handle arbitrary metadata
	Error    *string                `json:"error"`
}

// Response represents the structure that DigitalOcean Functions expect
type Response struct {
	StatusCode string            `json:"statusCode"`
	Headers    map[string]string `json:"headers"`
	Body       string            `json:"body"`
}

var client = &http.Client{Timeout: 20 * time.Second}

// Main is the function handler for DigitalOcean Functions
func Main(ctx context.Context, event Event) Response {
	chain := event.Chain
	if chain != "testnet" && chain != "base" {
		return errorResponse("Invalid chain parameter. Must be 'testnet' or 'base'.")
	}
	apiKey := os.Getenv("ALCHEMY_KEY")
	if apiKey == "" {
		return errorResponse("ALCHEMY_KEY environment variable is not set")
	}

	host := "base-mainnet"
	contractAddress := os.Getenv("DEPLOYED_SKYBUDS_BASE")
	genesis := int64(baseMainnetGenesis)
	if chain == "testnet" {
		host = "base-sepolia"
		contractAddress = os.Getenv("DEPLOYED_SKYBUDS_SEPOLIA")
		genesis = baseSepoliaGenesis
	}
	baseURL := fmt.Sprintf("https://%s.g.alchemy.com/nft/v3/%s/getNFTsForContract", host, apiKey)
	rpcURL := fmt.Sprintf("https://%s.g.alchemy.com/v2/%s", host, apiKey)

	// Mint times by decimal token ID. Best effort: on failure every token
	// falls back to Alchemy's mint object, then null.
	mintTimes, err := fetchMintTimes(ctx, rpcURL, contractAddress)
	if err != nil {
		fmt.Println("get_nfts: mint times unavailable:", err)
	}

	// Always an array, even when empty: the frontend expects one.
	metadata := []interface{}{}
	var skipped []string
	startToken := ""

	for page := 0; page < maxPages; page++ {
		alchemyResp, err := fetchPage(ctx, baseURL, contractAddress, startToken)
		if err != nil {
			fmt.Println("get_nfts:", err)
			// Nothing loaded yet: report the failure. Otherwise return the
			// tokens we have rather than none.
			if len(metadata) == 0 {
				return errorResponse("Error fetching data from Alchemy")
			}
			break
		}

		for _, nft := range alchemyResp.NFTs {
			// A token whose tokenURI could not be read comes back with an
			// empty metadata object (and raw.error set). Skip it, keep the rest.
			if len(nft.Raw.Metadata) == 0 {
				reason := "no metadata"
				if nft.Raw.Error != nil {
					reason = *nft.Raw.Error
				}
				skipped = append(skipped, fmt.Sprintf("%s (%s)", nft.TokenID, reason))
				continue
			}
			if _, ok := nft.Raw.Metadata["attributes"].([]interface{}); !ok {
				skipped = append(skipped, fmt.Sprintf("%s (no attributes)", nft.TokenID))
				continue
			}
			if _, ok := nft.Raw.Metadata["tokenId"]; !ok {
				nft.Raw.Metadata["tokenId"] = nft.TokenID
			}
			// The image is the full on-chain JPEG (~20 KB as base64). DO caps a
			// function's result at 1 MB, so keeping it would fail at ~50
			// tokens. The island doesn't need it; the app reads it from
			// tokenURI when a Skybud is selected (src/web3/skybudImage.ts).
			delete(nft.Raw.Metadata, "image")
			nft.Raw.Metadata["mintedAt"] = mintedAt(nft, mintTimes, genesis)
			metadata = append(metadata, nft.Raw.Metadata)
		}

		if alchemyResp.PageKey == nil || *alchemyResp.PageKey == "" {
			break
		}
		startToken = *alchemyResp.PageKey
	}

	if len(skipped) > 0 {
		fmt.Println("get_nfts: skipped tokens without usable metadata:", skipped)
	}

	metadataJSON, err := json.Marshal(metadata)
	if err != nil {
		return errorResponse("Error converting metadata to JSON string")
	}

	return Response{
		StatusCode: "200",
		Headers: map[string]string{
			"Content-Type": "application/json",
		},
		Body: string(metadataJSON),
	}
}

func fetchPage(ctx context.Context, baseURL, contractAddress, startToken string) (*AlchemyResponse, error) {
	q := url.Values{}
	q.Set("contractAddress", contractAddress)
	q.Set("withMetadata", "true")
	q.Set("limit", strconv.Itoa(pageLimit))
	if startToken != "" {
		q.Set("startToken", startToken)
	}

	req, err := http.NewRequestWithContext(ctx, "GET", baseURL+"?"+q.Encode(), nil)
	if err != nil {
		return nil, fmt.Errorf("creating request: %w", err)
	}
	resp, err := client.Do(req)
	if err != nil {
		// Don't print err: its message includes the URL, which holds the API key.
		return nil, fmt.Errorf("request failed (startToken %q)", startToken)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("Alchemy returned status %d (startToken %q)", resp.StatusCode, startToken)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("reading response body: %w", err)
	}
	var alchemyResp AlchemyResponse
	if err := json.Unmarshal(body, &alchemyResp); err != nil {
		return nil, fmt.Errorf("parsing Alchemy response: %w", err)
	}
	return &alchemyResp, nil
}

// Base chains have fixed 2-second blocks, so a block's time is
// genesis + 2*blockNumber. Only used when no timestamp is available; on the
// tokens checked (2026-12) it came out 2048 s later than the real block time
// on both chains, so treat it as approximate.
const (
	baseMainnetGenesis = 1686789347
	baseSepoliaGenesis = 1695768288
)

// mintedAt returns an ISO-8601 string, or nil when the mint time is unknown.
func mintedAt(nft AlchemyNFT, mintTimes map[string]string, genesis int64) interface{} {
	if t, ok := mintTimes[nft.TokenID]; ok && t != "" {
		return t
	}
	if nft.Mint.Timestamp != nil && *nft.Mint.Timestamp != "" {
		return *nft.Mint.Timestamp
	}
	if nft.Mint.BlockNumber != nil {
		return time.Unix(genesis+2**nft.Mint.BlockNumber, 0).UTC().Format(time.RFC3339)
	}
	return nil
}

type assetTransfersResponse struct {
	Result *struct {
		Transfers []struct {
			TokenID  string `json:"tokenId"`
			Metadata struct {
				BlockTimestamp string `json:"blockTimestamp"`
			} `json:"metadata"`
		} `json:"transfers"`
		PageKey *string `json:"pageKey"`
	} `json:"result"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

// fetchMintTimes lists the contract's mints (ERC-721 transfers from 0x0) with
// alchemy_getAssetTransfers and returns each token's block timestamp.
func fetchMintTimes(ctx context.Context, rpcURL, contractAddress string) (map[string]string, error) {
	times := map[string]string{}
	pageKey := ""
	for page := 0; page < maxPages; page++ {
		params := map[string]interface{}{
			"fromBlock":         "0x0",
			"toBlock":           "latest",
			"fromAddress":       "0x0000000000000000000000000000000000000000",
			"contractAddresses": []string{contractAddress},
			"category":          []string{"erc721"},
			"withMetadata":      true,
			"excludeZeroValue":  false,
			"maxCount":          "0x3e8",
			"order":             "asc",
		}
		if pageKey != "" {
			params["pageKey"] = pageKey
		}
		reqBody, _ := json.Marshal(map[string]interface{}{
			"id": 1, "jsonrpc": "2.0", "method": "alchemy_getAssetTransfers",
			"params": []interface{}{params},
		})
		req, err := http.NewRequestWithContext(ctx, "POST", rpcURL, bytes.NewReader(reqBody))
		if err != nil {
			return times, fmt.Errorf("creating request: %w", err)
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := client.Do(req)
		if err != nil {
			// Don't print err: its message includes the URL, which holds the API key.
			return times, fmt.Errorf("getAssetTransfers request failed")
		}
		body, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		if err != nil {
			return times, fmt.Errorf("reading getAssetTransfers response: %w", err)
		}
		if resp.StatusCode != http.StatusOK {
			return times, fmt.Errorf("getAssetTransfers returned status %d", resp.StatusCode)
		}
		var r assetTransfersResponse
		if err := json.Unmarshal(body, &r); err != nil {
			return times, fmt.Errorf("parsing getAssetTransfers response: %w", err)
		}
		if r.Error != nil {
			return times, fmt.Errorf("getAssetTransfers: %s", r.Error.Message)
		}
		if r.Result == nil {
			return times, fmt.Errorf("getAssetTransfers: empty result")
		}
		for _, t := range r.Result.Transfers {
			id, ok := new(big.Int).SetString(t.TokenID, 0) // "0x…" hex
			if !ok {
				continue
			}
			key := id.String()
			// Ascending order: keep the first mint of a token ID.
			if _, seen := times[key]; !seen {
				times[key] = t.Metadata.BlockTimestamp
			}
		}
		if r.Result.PageKey == nil || *r.Result.PageKey == "" {
			return times, nil
		}
		pageKey = *r.Result.PageKey
	}
	return times, nil
}

func errorResponse(message string) Response {
	jsonBody, _ := json.Marshal(map[string]string{"error": message})
	return Response{
		Body:       string(jsonBody),
		StatusCode: "500",
		Headers: map[string]string{
			"Content-Type": "application/json",
		},
	}
}
