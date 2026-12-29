import asyncio
import logging
import random
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone, timedelta
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from app.api.deps import get_current_user_id
from app.services import ai_service
from app.services import nif_service
from app.api.routes.market import _get_user_profile
from app.core.cache import cache_get, cache_set, cache_set_if_newer, acquire_lock, release_lock
from app.core.database import get_supabase, run_query
from app.core.finnhub import fh_quote, fh_metrics, fh_search
from app.core.limiter import limiter

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/market/screener", tags=["screener"])

# Real S&P 500 constituents (Wikipedia "List of S&P 500 companies", pulled fresh
# 2026-08-07 — 503 rows: the index tracks 500 companies but some (Alphabet,
# Fox Corp, ...) list two share classes, both real constituents). GICS Sector
# mapped onto the sector labels this file already used (Information Technology
# -> Technology, Health Care -> Healthcare) so _is_financial_sector/is_reit_sector
# in fundamental_analysis_service.py (which key off the LIVE Finnhub profile
# sector, not this field) are unaffected either way. Regenerate periodically —
# constituents change a few times a year.
UNIVERSE = [
    # ──── Communication Services ────
    {"ticker": "APP", "name": "AppLovin", "sector": "Communication Services", "industry": "Advertising"},
    {"ticker": "OMC", "name": "Omnicom Group", "sector": "Communication Services", "industry": "Advertising"},
    {"ticker": "TTD", "name": "Trade Desk (The)", "sector": "Communication Services", "industry": "Advertising"},
    {"ticker": "FOX", "name": "Fox Corporation (Class B)", "sector": "Communication Services", "industry": "Broadcasting"},
    {"ticker": "FOXA", "name": "Fox Corporation (Class A)", "sector": "Communication Services", "industry": "Broadcasting"},
    {"ticker": "WBD", "name": "Warner Bros. Discovery", "sector": "Communication Services", "industry": "Broadcasting"},
    {"ticker": "CHTR", "name": "Charter Communications", "sector": "Communication Services", "industry": "Cable & Satellite"},
    {"ticker": "CMCSA", "name": "Comcast", "sector": "Communication Services", "industry": "Cable & Satellite"},
    {"ticker": "T", "name": "AT&T", "sector": "Communication Services", "industry": "Integrated Telecommunication Services"},
    {"ticker": "VZ", "name": "Verizon", "sector": "Communication Services", "industry": "Integrated Telecommunication Services"},
    {"ticker": "TTWO", "name": "Take-Two Interactive", "sector": "Communication Services", "industry": "Interactive Home Entertainment"},
    {"ticker": "GOOG", "name": "Alphabet Inc. (Class C)", "sector": "Communication Services", "industry": "Interactive Media & Services"},
    {"ticker": "GOOGL", "name": "Alphabet Inc. (Class A)", "sector": "Communication Services", "industry": "Interactive Media & Services"},
    {"ticker": "META", "name": "Meta Platforms", "sector": "Communication Services", "industry": "Interactive Media & Services"},
    {"ticker": "DIS", "name": "Walt Disney Company (The)", "sector": "Communication Services", "industry": "Movies & Entertainment"},
    {"ticker": "LYV", "name": "Live Nation Entertainment", "sector": "Communication Services", "industry": "Movies & Entertainment"},
    {"ticker": "NFLX", "name": "Netflix", "sector": "Communication Services", "industry": "Movies & Entertainment"},
    {"ticker": "PSKY", "name": "Paramount Skydance Corporation", "sector": "Communication Services", "industry": "Movies & Entertainment"},
    {"ticker": "TKO", "name": "TKO Group Holdings", "sector": "Communication Services", "industry": "Movies & Entertainment"},
    {"ticker": "NWS", "name": "News Corp (Class B)", "sector": "Communication Services", "industry": "Publishing"},
    {"ticker": "NWSA", "name": "News Corp (Class A)", "sector": "Communication Services", "industry": "Publishing"},
    {"ticker": "ECHO", "name": "EchoStar", "sector": "Communication Services", "industry": "Wireless Telecommunication Services"},
    {"ticker": "TMUS", "name": "T-Mobile US", "sector": "Communication Services", "industry": "Wireless Telecommunication Services"},
    # ──── Consumer Discretionary ────
    {"ticker": "ROST", "name": "Ross Stores", "sector": "Consumer Discretionary", "industry": "Apparel Retail"},
    {"ticker": "TJX", "name": "TJX Companies", "sector": "Consumer Discretionary", "industry": "Apparel Retail"},
    {"ticker": "LULU", "name": "Lululemon Athletica", "sector": "Consumer Discretionary", "industry": "Apparel, Accessories & Luxury Goods"},
    {"ticker": "NKE", "name": "Nike, Inc.", "sector": "Consumer Discretionary", "industry": "Apparel, Accessories & Luxury Goods"},
    {"ticker": "RL", "name": "Ralph Lauren Corporation", "sector": "Consumer Discretionary", "industry": "Apparel, Accessories & Luxury Goods"},
    {"ticker": "TPR", "name": "Tapestry, Inc.", "sector": "Consumer Discretionary", "industry": "Apparel, Accessories & Luxury Goods"},
    {"ticker": "F", "name": "Ford Motor Company", "sector": "Consumer Discretionary", "industry": "Automobile Manufacturers"},
    {"ticker": "GM", "name": "General Motors", "sector": "Consumer Discretionary", "industry": "Automobile Manufacturers"},
    {"ticker": "TSLA", "name": "Tesla, Inc.", "sector": "Consumer Discretionary", "industry": "Automobile Manufacturers"},
    {"ticker": "APTV", "name": "Aptiv", "sector": "Consumer Discretionary", "industry": "Automotive Parts & Equipment"},
    {"ticker": "AZO", "name": "AutoZone", "sector": "Consumer Discretionary", "industry": "Automotive Retail"},
    {"ticker": "CVNA", "name": "Carvana", "sector": "Consumer Discretionary", "industry": "Automotive Retail"},
    {"ticker": "ORLY", "name": "O’Reilly Automotive", "sector": "Consumer Discretionary", "industry": "Automotive Retail"},
    {"ticker": "AMZN", "name": "Amazon", "sector": "Consumer Discretionary", "industry": "Broadline Retail"},
    {"ticker": "EBAY", "name": "eBay Inc.", "sector": "Consumer Discretionary", "industry": "Broadline Retail"},
    {"ticker": "LVS", "name": "Las Vegas Sands", "sector": "Consumer Discretionary", "industry": "Casinos & Gaming"},
    {"ticker": "MGM", "name": "MGM Resorts", "sector": "Consumer Discretionary", "industry": "Casinos & Gaming"},
    {"ticker": "WYNN", "name": "Wynn Resorts", "sector": "Consumer Discretionary", "industry": "Casinos & Gaming"},
    {"ticker": "BBY", "name": "Best Buy", "sector": "Consumer Discretionary", "industry": "Computer & Electronics Retail"},
    {"ticker": "GRMN", "name": "Garmin", "sector": "Consumer Discretionary", "industry": "Consumer Electronics"},
    {"ticker": "GPC", "name": "Genuine Parts Company", "sector": "Consumer Discretionary", "industry": "Distributors"},
    {"ticker": "DECK", "name": "Deckers Brands", "sector": "Consumer Discretionary", "industry": "Footwear"},
    {"ticker": "HD", "name": "Home Depot (The)", "sector": "Consumer Discretionary", "industry": "Home Improvement Retail"},
    {"ticker": "LOW", "name": "Lowe's", "sector": "Consumer Discretionary", "industry": "Home Improvement Retail"},
    {"ticker": "DHI", "name": "D. R. Horton", "sector": "Consumer Discretionary", "industry": "Homebuilding"},
    {"ticker": "LEN", "name": "Lennar", "sector": "Consumer Discretionary", "industry": "Homebuilding"},
    {"ticker": "NVR", "name": "NVR, Inc.", "sector": "Consumer Discretionary", "industry": "Homebuilding"},
    {"ticker": "PHM", "name": "PulteGroup", "sector": "Consumer Discretionary", "industry": "Homebuilding"},
    {"ticker": "WSM", "name": "Williams-Sonoma, Inc.", "sector": "Consumer Discretionary", "industry": "Homefurnishing Retail"},
    {"ticker": "ABNB", "name": "Airbnb", "sector": "Consumer Discretionary", "industry": "Hotels, Resorts & Cruise Lines"},
    {"ticker": "BKNG", "name": "Booking Holdings", "sector": "Consumer Discretionary", "industry": "Hotels, Resorts & Cruise Lines"},
    {"ticker": "CCL", "name": "Carnival Corporation", "sector": "Consumer Discretionary", "industry": "Hotels, Resorts & Cruise Lines"},
    {"ticker": "EXPE", "name": "Expedia Group", "sector": "Consumer Discretionary", "industry": "Hotels, Resorts & Cruise Lines"},
    {"ticker": "HLT", "name": "Hilton Worldwide", "sector": "Consumer Discretionary", "industry": "Hotels, Resorts & Cruise Lines"},
    {"ticker": "MAR", "name": "Marriott International", "sector": "Consumer Discretionary", "industry": "Hotels, Resorts & Cruise Lines"},
    {"ticker": "NCLH", "name": "Norwegian Cruise Line Holdings", "sector": "Consumer Discretionary", "industry": "Hotels, Resorts & Cruise Lines"},
    {"ticker": "RCL", "name": "Royal Caribbean Group", "sector": "Consumer Discretionary", "industry": "Hotels, Resorts & Cruise Lines"},
    {"ticker": "HAS", "name": "Hasbro", "sector": "Consumer Discretionary", "industry": "Leisure Products"},
    {"ticker": "TSCO", "name": "Tractor Supply", "sector": "Consumer Discretionary", "industry": "Other Specialty Retail"},
    {"ticker": "ULTA", "name": "Ulta Beauty", "sector": "Consumer Discretionary", "industry": "Other Specialty Retail"},
    {"ticker": "CMG", "name": "Chipotle Mexican Grill", "sector": "Consumer Discretionary", "industry": "Restaurants"},
    {"ticker": "DPZ", "name": "Domino's", "sector": "Consumer Discretionary", "industry": "Restaurants"},
    {"ticker": "DRI", "name": "Darden Restaurants", "sector": "Consumer Discretionary", "industry": "Restaurants"},
    {"ticker": "MCD", "name": "McDonald's", "sector": "Consumer Discretionary", "industry": "Restaurants"},
    {"ticker": "SBUX", "name": "Starbucks", "sector": "Consumer Discretionary", "industry": "Restaurants"},
    {"ticker": "YUM", "name": "Yum! Brands", "sector": "Consumer Discretionary", "industry": "Restaurants"},
    {"ticker": "DASH", "name": "DoorDash", "sector": "Consumer Discretionary", "industry": "Specialized Consumer Services"},
    # ──── Consumer Staples ────
    {"ticker": "ADM", "name": "Archer Daniels Midland", "sector": "Consumer Staples", "industry": "Agricultural Products & Services"},
    {"ticker": "BG", "name": "Bunge Global", "sector": "Consumer Staples", "industry": "Agricultural Products & Services"},
    {"ticker": "TAP", "name": "Molson Coors Beverage Company", "sector": "Consumer Staples", "industry": "Brewers"},
    {"ticker": "COST", "name": "Costco", "sector": "Consumer Staples", "industry": "Consumer Staples Merchandise Retail"},
    {"ticker": "DG", "name": "Dollar General", "sector": "Consumer Staples", "industry": "Consumer Staples Merchandise Retail"},
    {"ticker": "DLTR", "name": "Dollar Tree", "sector": "Consumer Staples", "industry": "Consumer Staples Merchandise Retail"},
    {"ticker": "TGT", "name": "Target Corporation", "sector": "Consumer Staples", "industry": "Consumer Staples Merchandise Retail"},
    {"ticker": "WMT", "name": "Walmart", "sector": "Consumer Staples", "industry": "Consumer Staples Merchandise Retail"},
    {"ticker": "BF-B", "name": "Brown–Forman", "sector": "Consumer Staples", "industry": "Distillers & Vintners"},
    {"ticker": "STZ", "name": "Constellation Brands", "sector": "Consumer Staples", "industry": "Distillers & Vintners"},
    {"ticker": "SYY", "name": "Sysco", "sector": "Consumer Staples", "industry": "Food Distributors"},
    {"ticker": "CASY", "name": "Casey's", "sector": "Consumer Staples", "industry": "Food Retail"},
    {"ticker": "KR", "name": "Kroger", "sector": "Consumer Staples", "industry": "Food Retail"},
    {"ticker": "CHD", "name": "Church & Dwight", "sector": "Consumer Staples", "industry": "Household Products"},
    {"ticker": "CL", "name": "Colgate-Palmolive", "sector": "Consumer Staples", "industry": "Household Products"},
    {"ticker": "CLX", "name": "Clorox", "sector": "Consumer Staples", "industry": "Household Products"},
    {"ticker": "KMB", "name": "Kimberly-Clark", "sector": "Consumer Staples", "industry": "Household Products"},
    {"ticker": "GIS", "name": "General Mills", "sector": "Consumer Staples", "industry": "Packaged Foods & Meats"},
    {"ticker": "HRL", "name": "Hormel Foods", "sector": "Consumer Staples", "industry": "Packaged Foods & Meats"},
    {"ticker": "HSY", "name": "Hershey Company (The)", "sector": "Consumer Staples", "industry": "Packaged Foods & Meats"},
    {"ticker": "KHC", "name": "Kraft Heinz", "sector": "Consumer Staples", "industry": "Packaged Foods & Meats"},
    {"ticker": "MDLZ", "name": "Mondelez International", "sector": "Consumer Staples", "industry": "Packaged Foods & Meats"},
    {"ticker": "MKC", "name": "McCormick & Company", "sector": "Consumer Staples", "industry": "Packaged Foods & Meats"},
    {"ticker": "SJM", "name": "J.M. Smucker Company (The)", "sector": "Consumer Staples", "industry": "Packaged Foods & Meats"},
    {"ticker": "TSN", "name": "Tyson Foods", "sector": "Consumer Staples", "industry": "Packaged Foods & Meats"},
    {"ticker": "EL", "name": "Estée Lauder Companies (The)", "sector": "Consumer Staples", "industry": "Personal Care Products"},
    {"ticker": "KVUE", "name": "Kenvue", "sector": "Consumer Staples", "industry": "Personal Care Products"},
    {"ticker": "PG", "name": "Procter & Gamble", "sector": "Consumer Staples", "industry": "Personal Care Products"},
    {"ticker": "KDP", "name": "Keurig Dr Pepper", "sector": "Consumer Staples", "industry": "Soft Drinks & Non-alcoholic Beverages"},
    {"ticker": "KO", "name": "Coca-Cola Company (The)", "sector": "Consumer Staples", "industry": "Soft Drinks & Non-alcoholic Beverages"},
    {"ticker": "MNST", "name": "Monster Beverage", "sector": "Consumer Staples", "industry": "Soft Drinks & Non-alcoholic Beverages"},
    {"ticker": "PEP", "name": "PepsiCo", "sector": "Consumer Staples", "industry": "Soft Drinks & Non-alcoholic Beverages"},
    {"ticker": "MO", "name": "Altria", "sector": "Consumer Staples", "industry": "Tobacco"},
    {"ticker": "PM", "name": "Philip Morris International", "sector": "Consumer Staples", "industry": "Tobacco"},
    # ──── Energy ────
    {"ticker": "CVX", "name": "Chevron Corporation", "sector": "Energy", "industry": "Integrated Oil & Gas"},
    {"ticker": "XOM", "name": "ExxonMobil", "sector": "Energy", "industry": "Integrated Oil & Gas"},
    {"ticker": "BKR", "name": "Baker Hughes", "sector": "Energy", "industry": "Oil & Gas Equipment & Services"},
    {"ticker": "HAL", "name": "Halliburton", "sector": "Energy", "industry": "Oil & Gas Equipment & Services"},
    {"ticker": "SLB", "name": "Schlumberger", "sector": "Energy", "industry": "Oil & Gas Equipment & Services"},
    {"ticker": "APA", "name": "APA Corporation", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "COP", "name": "ConocoPhillips", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "DVN", "name": "Devon Energy", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "EOG", "name": "EOG Resources", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "EQT", "name": "EQT Corporation", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "EXE", "name": "Expand Energy", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "FANG", "name": "Diamondback Energy", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "OXY", "name": "Occidental Petroleum", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "TPL", "name": "Texas Pacific Land Corporation", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "MPC", "name": "Marathon Petroleum", "sector": "Energy", "industry": "Oil & Gas Refining & Marketing"},
    {"ticker": "PSX", "name": "Phillips 66", "sector": "Energy", "industry": "Oil & Gas Refining & Marketing"},
    {"ticker": "VLO", "name": "Valero Energy", "sector": "Energy", "industry": "Oil & Gas Refining & Marketing"},
    {"ticker": "KMI", "name": "Kinder Morgan", "sector": "Energy", "industry": "Oil & Gas Storage & Transportation"},
    {"ticker": "OKE", "name": "Oneok", "sector": "Energy", "industry": "Oil & Gas Storage & Transportation"},
    {"ticker": "TRGP", "name": "Targa Resources", "sector": "Energy", "industry": "Oil & Gas Storage & Transportation"},
    {"ticker": "WMB", "name": "Williams Companies", "sector": "Energy", "industry": "Oil & Gas Storage & Transportation"},
    # ──── Financials ────
    {"ticker": "AMP", "name": "Ameriprise Financial", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "APO", "name": "Apollo Global Management", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "ARES", "name": "Ares Management", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "BEN", "name": "Franklin Resources", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "BLK", "name": "BlackRock", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "BNY", "name": "BNY Mellon", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "BX", "name": "Blackstone Inc.", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "IVZ", "name": "Invesco", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "KKR", "name": "KKR & Co.", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "NTRS", "name": "Northern Trust", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "STT", "name": "State Street Corporation", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "TROW", "name": "T. Rowe Price", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "AXP", "name": "American Express", "sector": "Financials", "industry": "Consumer Finance"},
    {"ticker": "COF", "name": "Capital One", "sector": "Financials", "industry": "Consumer Finance"},
    {"ticker": "SYF", "name": "Synchrony Financial", "sector": "Financials", "industry": "Consumer Finance"},
    {"ticker": "BAC", "name": "Bank of America", "sector": "Financials", "industry": "Diversified Banks"},
    {"ticker": "C", "name": "Citigroup", "sector": "Financials", "industry": "Diversified Banks"},
    {"ticker": "JPM", "name": "JPMorgan Chase", "sector": "Financials", "industry": "Diversified Banks"},
    {"ticker": "PNC", "name": "PNC Financial Services", "sector": "Financials", "industry": "Diversified Banks"},
    {"ticker": "TFC", "name": "Truist Financial", "sector": "Financials", "industry": "Diversified Banks"},
    {"ticker": "USB", "name": "U.S. Bancorp", "sector": "Financials", "industry": "Diversified Banks"},
    {"ticker": "WFC", "name": "Wells Fargo", "sector": "Financials", "industry": "Diversified Banks"},
    {"ticker": "CBOE", "name": "Cboe Global Markets", "sector": "Financials", "industry": "Financial Exchanges & Data"},
    {"ticker": "CME", "name": "CME Group", "sector": "Financials", "industry": "Financial Exchanges & Data"},
    {"ticker": "COIN", "name": "Coinbase", "sector": "Financials", "industry": "Financial Exchanges & Data"},
    {"ticker": "FDS", "name": "FactSet", "sector": "Financials", "industry": "Financial Exchanges & Data"},
    {"ticker": "ICE", "name": "Intercontinental Exchange", "sector": "Financials", "industry": "Financial Exchanges & Data"},
    {"ticker": "MCO", "name": "Moody's Corporation", "sector": "Financials", "industry": "Financial Exchanges & Data"},
    {"ticker": "MSCI", "name": "MSCI Inc.", "sector": "Financials", "industry": "Financial Exchanges & Data"},
    {"ticker": "NDAQ", "name": "Nasdaq, Inc.", "sector": "Financials", "industry": "Financial Exchanges & Data"},
    {"ticker": "SPGI", "name": "S&P Global", "sector": "Financials", "industry": "Financial Exchanges & Data"},
    {"ticker": "AJG", "name": "Arthur J. Gallagher & Co.", "sector": "Financials", "industry": "Insurance Brokers"},
    {"ticker": "AON", "name": "Aon plc", "sector": "Financials", "industry": "Insurance Brokers"},
    {"ticker": "BRO", "name": "Brown & Brown", "sector": "Financials", "industry": "Insurance Brokers"},
    {"ticker": "ERIE", "name": "Erie Indemnity", "sector": "Financials", "industry": "Insurance Brokers"},
    {"ticker": "MRSH", "name": "Marsh McLennan", "sector": "Financials", "industry": "Insurance Brokers"},
    {"ticker": "WTW", "name": "Willis Towers Watson", "sector": "Financials", "industry": "Insurance Brokers"},
    {"ticker": "GS", "name": "Goldman Sachs", "sector": "Financials", "industry": "Investment Banking & Brokerage"},
    {"ticker": "HOOD", "name": "Robinhood Markets", "sector": "Financials", "industry": "Investment Banking & Brokerage"},
    {"ticker": "IBKR", "name": "Interactive Brokers", "sector": "Financials", "industry": "Investment Banking & Brokerage"},
    {"ticker": "MS", "name": "Morgan Stanley", "sector": "Financials", "industry": "Investment Banking & Brokerage"},
    {"ticker": "RJF", "name": "Raymond James Financial", "sector": "Financials", "industry": "Investment Banking & Brokerage"},
    {"ticker": "SCHW", "name": "Charles Schwab Corporation", "sector": "Financials", "industry": "Investment Banking & Brokerage"},
    {"ticker": "AFL", "name": "Aflac", "sector": "Financials", "industry": "Life & Health Insurance"},
    {"ticker": "GL", "name": "Globe Life", "sector": "Financials", "industry": "Life & Health Insurance"},
    {"ticker": "MET", "name": "MetLife", "sector": "Financials", "industry": "Life & Health Insurance"},
    {"ticker": "PFG", "name": "Principal Financial Group", "sector": "Financials", "industry": "Life & Health Insurance"},
    {"ticker": "PRU", "name": "Prudential Financial", "sector": "Financials", "industry": "Life & Health Insurance"},
    {"ticker": "BRK-B", "name": "Berkshire Hathaway", "sector": "Financials", "industry": "Multi-Sector Holdings"},
    {"ticker": "AIG", "name": "American International Group", "sector": "Financials", "industry": "Multi-line Insurance"},
    {"ticker": "AIZ", "name": "Assurant", "sector": "Financials", "industry": "Multi-line Insurance"},
    {"ticker": "L", "name": "Loews Corporation", "sector": "Financials", "industry": "Multi-line Insurance"},
    {"ticker": "ACGL", "name": "Arch Capital Group", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "ALL", "name": "Allstate", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "CB", "name": "Chubb Limited", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "CINF", "name": "Cincinnati Financial", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "HIG", "name": "Hartford (The)", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "PGR", "name": "Progressive Corporation", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "TRV", "name": "Travelers Companies (The)", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "WRB", "name": "W. R. Berkley Corporation", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "CFG", "name": "Citizens Financial Group", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "FITB", "name": "Fifth Third Bancorp", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "HBAN", "name": "Huntington Bancshares", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "KEY", "name": "KeyCorp", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "MTB", "name": "M&T Bank", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "RF", "name": "Regions Financial Corporation", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "EG", "name": "Everest Group", "sector": "Financials", "industry": "Reinsurance"},
    {"ticker": "CPAY", "name": "Corpay", "sector": "Financials", "industry": "Transaction & Payment Processing Services"},
    {"ticker": "FIS", "name": "Fidelity National Information Services", "sector": "Financials", "industry": "Transaction & Payment Processing Services"},
    {"ticker": "FISV", "name": "Fiserv", "sector": "Financials", "industry": "Transaction & Payment Processing Services"},
    {"ticker": "GPN", "name": "Global Payments", "sector": "Financials", "industry": "Transaction & Payment Processing Services"},
    {"ticker": "JKHY", "name": "Jack Henry & Associates", "sector": "Financials", "industry": "Transaction & Payment Processing Services"},
    {"ticker": "MA", "name": "Mastercard", "sector": "Financials", "industry": "Transaction & Payment Processing Services"},
    {"ticker": "PYPL", "name": "PayPal", "sector": "Financials", "industry": "Transaction & Payment Processing Services"},
    {"ticker": "V", "name": "Visa Inc.", "sector": "Financials", "industry": "Transaction & Payment Processing Services"},
    {"ticker": "XYZ", "name": "Block, Inc.", "sector": "Financials", "industry": "Transaction & Payment Processing Services"},
    # ──── Healthcare ────
    {"ticker": "ABBV", "name": "AbbVie", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "AMGN", "name": "Amgen", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "BIIB", "name": "Biogen", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "GILD", "name": "Gilead Sciences", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "INCY", "name": "Incyte", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "MRNA", "name": "Moderna", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "REGN", "name": "Regeneron Pharmaceuticals", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "VRTX", "name": "Vertex Pharmaceuticals", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "CAH", "name": "Cardinal Health", "sector": "Healthcare", "industry": "Health Care Distributors"},
    {"ticker": "COR", "name": "Cencora", "sector": "Healthcare", "industry": "Health Care Distributors"},
    {"ticker": "HSIC", "name": "Henry Schein", "sector": "Healthcare", "industry": "Health Care Distributors"},
    {"ticker": "MCK", "name": "McKesson Corporation", "sector": "Healthcare", "industry": "Health Care Distributors"},
    {"ticker": "ABT", "name": "Abbott Laboratories", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "BAX", "name": "Baxter International", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "BDX", "name": "Becton Dickinson", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "BSX", "name": "Boston Scientific", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "DXCM", "name": "Dexcom", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "EW", "name": "Edwards Lifesciences", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "GEHC", "name": "GE HealthCare", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "IDXX", "name": "Idexx Laboratories", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "ISRG", "name": "Intuitive Surgical", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "MDT", "name": "Medtronic", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "PODD", "name": "Insulet Corporation", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "RMD", "name": "ResMed", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "RVTY", "name": "Revvity", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "STE", "name": "Steris", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "SYK", "name": "Stryker Corporation", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "ZBH", "name": "Zimmer Biomet", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "HCA", "name": "HCA Healthcare", "sector": "Healthcare", "industry": "Health Care Facilities"},
    {"ticker": "UHS", "name": "Universal Health Services", "sector": "Healthcare", "industry": "Health Care Facilities"},
    {"ticker": "CI", "name": "Cigna", "sector": "Healthcare", "industry": "Health Care Services"},
    {"ticker": "CVS", "name": "CVS Health", "sector": "Healthcare", "industry": "Health Care Services"},
    {"ticker": "DGX", "name": "Quest Diagnostics", "sector": "Healthcare", "industry": "Health Care Services"},
    {"ticker": "DVA", "name": "DaVita", "sector": "Healthcare", "industry": "Health Care Services"},
    {"ticker": "LH", "name": "Labcorp", "sector": "Healthcare", "industry": "Health Care Services"},
    {"ticker": "ALGN", "name": "Align Technology", "sector": "Healthcare", "industry": "Health Care Supplies"},
    {"ticker": "COO", "name": "Cooper Companies (The)", "sector": "Healthcare", "industry": "Health Care Supplies"},
    {"ticker": "WST", "name": "West Pharmaceutical Services", "sector": "Healthcare", "industry": "Health Care Supplies"},
    {"ticker": "SOLV", "name": "Solventum", "sector": "Healthcare", "industry": "Health Care Technology"},
    {"ticker": "VEEV", "name": "Veeva Systems", "sector": "Healthcare", "industry": "Health Care Technology"},
    {"ticker": "A", "name": "Agilent Technologies", "sector": "Healthcare", "industry": "Life Sciences Tools & Services"},
    {"ticker": "CRL", "name": "Charles River Laboratories", "sector": "Healthcare", "industry": "Life Sciences Tools & Services"},
    {"ticker": "DHR", "name": "Danaher Corporation", "sector": "Healthcare", "industry": "Life Sciences Tools & Services"},
    {"ticker": "IQV", "name": "IQVIA", "sector": "Healthcare", "industry": "Life Sciences Tools & Services"},
    {"ticker": "MTD", "name": "Mettler Toledo", "sector": "Healthcare", "industry": "Life Sciences Tools & Services"},
    {"ticker": "TECH", "name": "Bio-Techne", "sector": "Healthcare", "industry": "Life Sciences Tools & Services"},
    {"ticker": "TMO", "name": "Thermo Fisher Scientific", "sector": "Healthcare", "industry": "Life Sciences Tools & Services"},
    {"ticker": "WAT", "name": "Waters Corporation", "sector": "Healthcare", "industry": "Life Sciences Tools & Services"},
    {"ticker": "CNC", "name": "Centene Corporation", "sector": "Healthcare", "industry": "Managed Health Care"},
    {"ticker": "ELV", "name": "Elevance Health", "sector": "Healthcare", "industry": "Managed Health Care"},
    {"ticker": "HUM", "name": "Humana", "sector": "Healthcare", "industry": "Managed Health Care"},
    {"ticker": "UNH", "name": "UnitedHealth Group", "sector": "Healthcare", "industry": "Managed Health Care"},
    {"ticker": "BMY", "name": "Bristol Myers Squibb", "sector": "Healthcare", "industry": "Pharmaceuticals"},
    {"ticker": "JNJ", "name": "Johnson & Johnson", "sector": "Healthcare", "industry": "Pharmaceuticals"},
    {"ticker": "LLY", "name": "Lilly (Eli)", "sector": "Healthcare", "industry": "Pharmaceuticals"},
    {"ticker": "MRK", "name": "Merck & Co.", "sector": "Healthcare", "industry": "Pharmaceuticals"},
    {"ticker": "PFE", "name": "Pfizer", "sector": "Healthcare", "industry": "Pharmaceuticals"},
    {"ticker": "VTRS", "name": "Viatris", "sector": "Healthcare", "industry": "Pharmaceuticals"},
    {"ticker": "ZTS", "name": "Zoetis", "sector": "Healthcare", "industry": "Pharmaceuticals"},
    # ──── Industrials ────
    {"ticker": "AXON", "name": "Axon Enterprise", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "BA", "name": "Boeing", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "GD", "name": "General Dynamics", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "GE", "name": "GE Aerospace", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "HII", "name": "Huntington Ingalls Industries", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "HONA", "name": "Honeywell Aerospace", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "HWM", "name": "Howmet Aerospace", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "LHX", "name": "L3Harris", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "LMT", "name": "Lockheed Martin", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "NOC", "name": "Northrop Grumman", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "RTX", "name": "RTX Corporation", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "TDG", "name": "TransDigm Group", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "TXT", "name": "Textron", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "DE", "name": "Deere & Company", "sector": "Industrials", "industry": "Agricultural & Farm Machinery"},
    {"ticker": "CHRW", "name": "C.H. Robinson", "sector": "Industrials", "industry": "Air Freight & Logistics"},
    {"ticker": "EXPD", "name": "Expeditors International", "sector": "Industrials", "industry": "Air Freight & Logistics"},
    {"ticker": "FDX", "name": "FedEx", "sector": "Industrials", "industry": "Air Freight & Logistics"},
    {"ticker": "UPS", "name": "United Parcel Service", "sector": "Industrials", "industry": "Air Freight & Logistics"},
    {"ticker": "ALLE", "name": "Allegion", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "AOS", "name": "A. O. Smith", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "BLDR", "name": "Builders FirstSource", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "CARR", "name": "Carrier Global", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "FERG", "name": "Ferguson Enterprises", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "JCI", "name": "Johnson Controls", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "LII", "name": "Lennox International", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "MAS", "name": "Masco", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "TT", "name": "Trane Technologies", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "FDXF", "name": "FedEx Freight", "sector": "Industrials", "industry": "Cargo Ground Transportation"},
    {"ticker": "JBHT", "name": "J.B. Hunt", "sector": "Industrials", "industry": "Cargo Ground Transportation"},
    {"ticker": "ODFL", "name": "Old Dominion", "sector": "Industrials", "industry": "Cargo Ground Transportation"},
    {"ticker": "EME", "name": "Emcor", "sector": "Industrials", "industry": "Construction & Engineering"},
    {"ticker": "FIX", "name": "Comfort Systems USA", "sector": "Industrials", "industry": "Construction & Engineering"},
    {"ticker": "J", "name": "Jacobs Solutions", "sector": "Industrials", "industry": "Construction & Engineering"},
    {"ticker": "PWR", "name": "Quanta Services", "sector": "Industrials", "industry": "Construction & Engineering"},
    {"ticker": "CAT", "name": "Caterpillar Inc.", "sector": "Industrials", "industry": "Construction Machinery & Heavy Transportation Equipment"},
    {"ticker": "CMI", "name": "Cummins", "sector": "Industrials", "industry": "Construction Machinery & Heavy Transportation Equipment"},
    {"ticker": "PCAR", "name": "Paccar", "sector": "Industrials", "industry": "Construction Machinery & Heavy Transportation Equipment"},
    {"ticker": "WAB", "name": "Wabtec", "sector": "Industrials", "industry": "Construction Machinery & Heavy Transportation Equipment"},
    {"ticker": "BR", "name": "Broadridge Financial Solutions", "sector": "Industrials", "industry": "Data Processing & Outsourced Services"},
    {"ticker": "CPRT", "name": "Copart", "sector": "Industrials", "industry": "Diversified Support Services"},
    {"ticker": "CTAS", "name": "Cintas", "sector": "Industrials", "industry": "Diversified Support Services"},
    {"ticker": "LDOS", "name": "Leidos", "sector": "Industrials", "industry": "Diversified Support Services"},
    {"ticker": "AME", "name": "Ametek", "sector": "Industrials", "industry": "Electrical Components & Equipment"},
    {"ticker": "EMR", "name": "Emerson Electric", "sector": "Industrials", "industry": "Electrical Components & Equipment"},
    {"ticker": "ETN", "name": "Eaton Corporation", "sector": "Industrials", "industry": "Electrical Components & Equipment"},
    {"ticker": "ROK", "name": "Rockwell Automation", "sector": "Industrials", "industry": "Electrical Components & Equipment"},
    {"ticker": "VRT", "name": "Vertiv", "sector": "Industrials", "industry": "Electrical Components & Equipment"},
    {"ticker": "ROL", "name": "Rollins, Inc.", "sector": "Industrials", "industry": "Environmental & Facilities Services"},
    {"ticker": "RSG", "name": "Republic Services", "sector": "Industrials", "industry": "Environmental & Facilities Services"},
    {"ticker": "VLTO", "name": "Veralto", "sector": "Industrials", "industry": "Environmental & Facilities Services"},
    {"ticker": "WM", "name": "Waste Management", "sector": "Industrials", "industry": "Environmental & Facilities Services"},
    {"ticker": "GEV", "name": "GE Vernova", "sector": "Industrials", "industry": "Heavy Electrical Equipment"},
    {"ticker": "GNRC", "name": "Generac", "sector": "Industrials", "industry": "Heavy Electrical Equipment"},
    {"ticker": "ADP", "name": "Automatic Data Processing", "sector": "Industrials", "industry": "Human Resource & Employment Services"},
    {"ticker": "PAYX", "name": "Paychex", "sector": "Industrials", "industry": "Human Resource & Employment Services"},
    {"ticker": "DD", "name": "DuPont", "sector": "Industrials", "industry": "Industrial Conglomerates"},
    {"ticker": "HON", "name": "Honeywell Technologies", "sector": "Industrials", "industry": "Industrial Conglomerates"},
    {"ticker": "MMM", "name": "3M", "sector": "Industrials", "industry": "Industrial Conglomerates"},
    {"ticker": "DOV", "name": "Dover Corporation", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "FTV", "name": "Fortive", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "GWW", "name": "W. W. Grainger", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "HUBB", "name": "Hubbell Incorporated", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "IEX", "name": "IDEX Corporation", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "IR", "name": "Ingersoll Rand", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "ITW", "name": "Illinois Tool Works", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "NDSN", "name": "Nordson Corporation", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "OTIS", "name": "Otis Worldwide", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "PH", "name": "Parker Hannifin", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "PNR", "name": "Pentair", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "SNA", "name": "Snap-on", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "SWK", "name": "Stanley Black & Decker", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "XYL", "name": "Xylem Inc.", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "DAL", "name": "Delta Air Lines", "sector": "Industrials", "industry": "Passenger Airlines"},
    {"ticker": "LUV", "name": "Southwest Airlines", "sector": "Industrials", "industry": "Passenger Airlines"},
    {"ticker": "UAL", "name": "United Airlines Holdings", "sector": "Industrials", "industry": "Passenger Airlines"},
    {"ticker": "UBER", "name": "Uber", "sector": "Industrials", "industry": "Passenger Ground Transportation"},
    {"ticker": "CSX", "name": "CSX Corporation", "sector": "Industrials", "industry": "Rail Transportation"},
    {"ticker": "NSC", "name": "Norfolk Southern", "sector": "Industrials", "industry": "Rail Transportation"},
    {"ticker": "UNP", "name": "Union Pacific Corporation", "sector": "Industrials", "industry": "Rail Transportation"},
    {"ticker": "EFX", "name": "Equifax", "sector": "Industrials", "industry": "Research & Consulting Services"},
    {"ticker": "VRSK", "name": "Verisk Analytics", "sector": "Industrials", "industry": "Research & Consulting Services"},
    {"ticker": "FAST", "name": "Fastenal", "sector": "Industrials", "industry": "Trading Companies & Distributors"},
    {"ticker": "URI", "name": "United Rentals", "sector": "Industrials", "industry": "Trading Companies & Distributors"},
    # ──── Materials ────
    {"ticker": "DOW", "name": "Dow Inc.", "sector": "Materials", "industry": "Commodity Chemicals"},
    {"ticker": "CRH", "name": "CRH plc", "sector": "Materials", "industry": "Construction Materials"},
    {"ticker": "MLM", "name": "Martin Marietta Materials", "sector": "Materials", "industry": "Construction Materials"},
    {"ticker": "VMC", "name": "Vulcan Materials Company", "sector": "Materials", "industry": "Construction Materials"},
    {"ticker": "FCX", "name": "Freeport-McMoRan", "sector": "Materials", "industry": "Copper"},
    {"ticker": "CF", "name": "CF Industries", "sector": "Materials", "industry": "Fertilizers & Agricultural Chemicals"},
    {"ticker": "CTVA", "name": "Corteva", "sector": "Materials", "industry": "Fertilizers & Agricultural Chemicals"},
    {"ticker": "MOS", "name": "Mosaic Company (The)", "sector": "Materials", "industry": "Fertilizers & Agricultural Chemicals"},
    {"ticker": "NEM", "name": "Newmont", "sector": "Materials", "industry": "Gold"},
    {"ticker": "APD", "name": "Air Products", "sector": "Materials", "industry": "Industrial Gases"},
    {"ticker": "LIN", "name": "Linde plc", "sector": "Materials", "industry": "Industrial Gases"},
    {"ticker": "BALL", "name": "Ball Corporation", "sector": "Materials", "industry": "Metal, Glass & Plastic Containers"},
    {"ticker": "AMCR", "name": "Amcor", "sector": "Materials", "industry": "Paper & Plastic Packaging Products & Materials"},
    {"ticker": "AVY", "name": "Avery Dennison", "sector": "Materials", "industry": "Paper & Plastic Packaging Products & Materials"},
    {"ticker": "IP", "name": "International Paper", "sector": "Materials", "industry": "Paper & Plastic Packaging Products & Materials"},
    {"ticker": "PKG", "name": "Packaging Corporation of America", "sector": "Materials", "industry": "Paper & Plastic Packaging Products & Materials"},
    {"ticker": "SW", "name": "Smurfit Westrock", "sector": "Materials", "industry": "Paper & Plastic Packaging Products & Materials"},
    {"ticker": "ALB", "name": "Albemarle Corporation", "sector": "Materials", "industry": "Specialty Chemicals"},
    {"ticker": "ECL", "name": "Ecolab", "sector": "Materials", "industry": "Specialty Chemicals"},
    {"ticker": "IFF", "name": "International Flavors & Fragrances", "sector": "Materials", "industry": "Specialty Chemicals"},
    {"ticker": "LYB", "name": "LyondellBasell", "sector": "Materials", "industry": "Specialty Chemicals"},
    {"ticker": "PPG", "name": "PPG Industries", "sector": "Materials", "industry": "Specialty Chemicals"},
    {"ticker": "SHW", "name": "Sherwin-Williams", "sector": "Materials", "industry": "Specialty Chemicals"},
    {"ticker": "NUE", "name": "Nucor", "sector": "Materials", "industry": "Steel"},
    {"ticker": "STLD", "name": "Steel Dynamics", "sector": "Materials", "industry": "Steel"},
    # ──── Real Estate ────
    {"ticker": "DLR", "name": "Digital Realty", "sector": "Real Estate", "industry": "Data Center REITs"},
    {"ticker": "EQIX", "name": "Equinix", "sector": "Real Estate", "industry": "Data Center REITs"},
    {"ticker": "DOC", "name": "Healthpeak Properties", "sector": "Real Estate", "industry": "Health Care REITs"},
    {"ticker": "VTR", "name": "Ventas", "sector": "Real Estate", "industry": "Health Care REITs"},
    {"ticker": "WELL", "name": "Welltower", "sector": "Real Estate", "industry": "Health Care REITs"},
    {"ticker": "HST", "name": "Host Hotels & Resorts", "sector": "Real Estate", "industry": "Hotel & Resort REITs"},
    {"ticker": "VICI", "name": "Vici Properties", "sector": "Real Estate", "industry": "Hotel & Resort REITs"},
    {"ticker": "PLD", "name": "Prologis", "sector": "Real Estate", "industry": "Industrial REITs"},
    {"ticker": "AVB", "name": "AvalonBay Communities", "sector": "Real Estate", "industry": "Multi-Family Residential REITs"},
    {"ticker": "CPT", "name": "Camden Property Trust", "sector": "Real Estate", "industry": "Multi-Family Residential REITs"},
    {"ticker": "EQR", "name": "Equity Residential", "sector": "Real Estate", "industry": "Multi-Family Residential REITs"},
    {"ticker": "ESS", "name": "Essex Property Trust", "sector": "Real Estate", "industry": "Multi-Family Residential REITs"},
    {"ticker": "MAA", "name": "Mid-America Apartment Communities", "sector": "Real Estate", "industry": "Multi-Family Residential REITs"},
    {"ticker": "UDR", "name": "UDR, Inc.", "sector": "Real Estate", "industry": "Multi-Family Residential REITs"},
    {"ticker": "ARE", "name": "Alexandria Real Estate Equities", "sector": "Real Estate", "industry": "Office REITs"},
    {"ticker": "BXP", "name": "BXP, Inc.", "sector": "Real Estate", "industry": "Office REITs"},
    {"ticker": "IRM", "name": "Iron Mountain", "sector": "Real Estate", "industry": "Other Specialized REITs"},
    {"ticker": "CBRE", "name": "CBRE Group", "sector": "Real Estate", "industry": "Real Estate Services"},
    {"ticker": "CSGP", "name": "CoStar Group", "sector": "Real Estate", "industry": "Real Estate Services"},
    {"ticker": "FRT", "name": "Federal Realty Investment Trust", "sector": "Real Estate", "industry": "Retail REITs"},
    {"ticker": "KIM", "name": "Kimco Realty", "sector": "Real Estate", "industry": "Retail REITs"},
    {"ticker": "O", "name": "Realty Income", "sector": "Real Estate", "industry": "Retail REITs"},
    {"ticker": "REG", "name": "Regency Centers", "sector": "Real Estate", "industry": "Retail REITs"},
    {"ticker": "SPG", "name": "Simon Property Group", "sector": "Real Estate", "industry": "Retail REITs"},
    {"ticker": "EXR", "name": "Extra Space Storage", "sector": "Real Estate", "industry": "Self-Storage REITs"},
    {"ticker": "PSA", "name": "Public Storage", "sector": "Real Estate", "industry": "Self-Storage REITs"},
    {"ticker": "INVH", "name": "Invitation Homes", "sector": "Real Estate", "industry": "Single-Family Residential REITs"},
    {"ticker": "AMT", "name": "American Tower", "sector": "Real Estate", "industry": "Telecom Tower REITs"},
    {"ticker": "CCI", "name": "Crown Castle", "sector": "Real Estate", "industry": "Telecom Tower REITs"},
    {"ticker": "SBAC", "name": "SBA Communications", "sector": "Real Estate", "industry": "Telecom Tower REITs"},
    {"ticker": "WY", "name": "Weyerhaeuser", "sector": "Real Estate", "industry": "Timber REITs"},
    # ──── Technology ────
    {"ticker": "ADBE", "name": "Adobe Inc.", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "ADSK", "name": "Autodesk", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "CDNS", "name": "Cadence Design Systems", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "CRM", "name": "Salesforce", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "DDOG", "name": "Datadog", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "FICO", "name": "Fair Isaac", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "INTU", "name": "Intuit", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "ORCL", "name": "Oracle Corporation", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "PLTR", "name": "Palantir Technologies", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "PTC", "name": "PTC Inc.", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "SNPS", "name": "Synopsys", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "TRMB", "name": "Trimble Inc.", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "TYL", "name": "Tyler Technologies", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "WDAY", "name": "Workday, Inc.", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "ANET", "name": "Arista Networks", "sector": "Technology", "industry": "Communications Equipment"},
    {"ticker": "CIEN", "name": "Ciena", "sector": "Technology", "industry": "Communications Equipment"},
    {"ticker": "CSCO", "name": "Cisco", "sector": "Technology", "industry": "Communications Equipment"},
    {"ticker": "FFIV", "name": "F5, Inc.", "sector": "Technology", "industry": "Communications Equipment"},
    {"ticker": "LITE", "name": "Lumentum", "sector": "Technology", "industry": "Communications Equipment"},
    {"ticker": "MSI", "name": "Motorola Solutions", "sector": "Technology", "industry": "Communications Equipment"},
    {"ticker": "APH", "name": "Amphenol", "sector": "Technology", "industry": "Electronic Components"},
    {"ticker": "COHR", "name": "Coherent Corp.", "sector": "Technology", "industry": "Electronic Components"},
    {"ticker": "GLW", "name": "Corning Inc.", "sector": "Technology", "industry": "Electronic Components"},
    {"ticker": "KEYS", "name": "Keysight Technologies", "sector": "Technology", "industry": "Electronic Equipment & Instruments"},
    {"ticker": "ROP", "name": "Roper Technologies", "sector": "Technology", "industry": "Electronic Equipment & Instruments"},
    {"ticker": "TDY", "name": "Teledyne Technologies", "sector": "Technology", "industry": "Electronic Equipment & Instruments"},
    {"ticker": "ZBRA", "name": "Zebra Technologies", "sector": "Technology", "industry": "Electronic Equipment & Instruments"},
    {"ticker": "FLEX", "name": "Flex Ltd.", "sector": "Technology", "industry": "Electronic Manufacturing Services"},
    {"ticker": "JBL", "name": "Jabil", "sector": "Technology", "industry": "Electronic Manufacturing Services"},
    {"ticker": "TEL", "name": "TE Connectivity", "sector": "Technology", "industry": "Electronic Manufacturing Services"},
    {"ticker": "ACN", "name": "Accenture", "sector": "Technology", "industry": "IT Consulting & Other Services"},
    {"ticker": "CTSH", "name": "Cognizant", "sector": "Technology", "industry": "IT Consulting & Other Services"},
    {"ticker": "IBM", "name": "IBM", "sector": "Technology", "industry": "IT Consulting & Other Services"},
    {"ticker": "IT", "name": "Gartner", "sector": "Technology", "industry": "IT Consulting & Other Services"},
    {"ticker": "AKAM", "name": "Akamai Technologies", "sector": "Technology", "industry": "Internet Services & Infrastructure"},
    {"ticker": "GDDY", "name": "GoDaddy", "sector": "Technology", "industry": "Internet Services & Infrastructure"},
    {"ticker": "VRSN", "name": "Verisign", "sector": "Technology", "industry": "Internet Services & Infrastructure"},
    {"ticker": "AMAT", "name": "Applied Materials", "sector": "Technology", "industry": "Semiconductor Materials & Equipment"},
    {"ticker": "KLAC", "name": "KLA Corporation", "sector": "Technology", "industry": "Semiconductor Materials & Equipment"},
    {"ticker": "LRCX", "name": "Lam Research", "sector": "Technology", "industry": "Semiconductor Materials & Equipment"},
    {"ticker": "Q", "name": "Qnity Electronics", "sector": "Technology", "industry": "Semiconductor Materials & Equipment"},
    {"ticker": "TER", "name": "Teradyne", "sector": "Technology", "industry": "Semiconductor Materials & Equipment"},
    {"ticker": "ADI", "name": "Analog Devices", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "AMD", "name": "Advanced Micro Devices", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "AVGO", "name": "Broadcom", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "FSLR", "name": "First Solar", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "INTC", "name": "Intel", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "MCHP", "name": "Microchip Technology", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "MPWR", "name": "Monolithic Power Systems", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "MRVL", "name": "Marvell Technology", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "MU", "name": "Micron Technology", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "NVDA", "name": "Nvidia", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "NXPI", "name": "NXP Semiconductors", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "ON", "name": "ON Semiconductor", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "QCOM", "name": "Qualcomm", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "SWKS", "name": "Skyworks Solutions", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "TXN", "name": "Texas Instruments", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "CRWD", "name": "CrowdStrike", "sector": "Technology", "industry": "Systems Software"},
    {"ticker": "FTNT", "name": "Fortinet", "sector": "Technology", "industry": "Systems Software"},
    {"ticker": "GEN", "name": "Gen Digital", "sector": "Technology", "industry": "Systems Software"},
    {"ticker": "MSFT", "name": "Microsoft", "sector": "Technology", "industry": "Systems Software"},
    {"ticker": "NOW", "name": "ServiceNow", "sector": "Technology", "industry": "Systems Software"},
    {"ticker": "PANW", "name": "Palo Alto Networks", "sector": "Technology", "industry": "Systems Software"},
    {"ticker": "CDW", "name": "CDW Corporation", "sector": "Technology", "industry": "Technology Distributors"},
    {"ticker": "AAPL", "name": "Apple Inc.", "sector": "Technology", "industry": "Technology Hardware, Storage & Peripherals"},
    {"ticker": "DELL", "name": "Dell Technologies", "sector": "Technology", "industry": "Technology Hardware, Storage & Peripherals"},
    {"ticker": "HPE", "name": "Hewlett Packard Enterprise", "sector": "Technology", "industry": "Technology Hardware, Storage & Peripherals"},
    {"ticker": "HPQ", "name": "HP Inc.", "sector": "Technology", "industry": "Technology Hardware, Storage & Peripherals"},
    {"ticker": "NTAP", "name": "NetApp", "sector": "Technology", "industry": "Technology Hardware, Storage & Peripherals"},
    {"ticker": "SMCI", "name": "Supermicro", "sector": "Technology", "industry": "Technology Hardware, Storage & Peripherals"},
    {"ticker": "SNDK", "name": "Sandisk", "sector": "Technology", "industry": "Technology Hardware, Storage & Peripherals"},
    {"ticker": "STX", "name": "Seagate Technology", "sector": "Technology", "industry": "Technology Hardware, Storage & Peripherals"},
    {"ticker": "WDC", "name": "Western Digital", "sector": "Technology", "industry": "Technology Hardware, Storage & Peripherals"},
    # ──── Utilities ────
    {"ticker": "AEP", "name": "American Electric Power", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "CEG", "name": "Constellation Energy", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "DUK", "name": "Duke Energy", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "EIX", "name": "Edison International", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "ES", "name": "Eversource Energy", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "ETR", "name": "Entergy", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "EVRG", "name": "Evergy", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "EXC", "name": "Exelon", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "FE", "name": "FirstEnergy", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "LNT", "name": "Alliant Energy", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "PEG", "name": "Public Service Enterprise Group", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "PPL", "name": "PPL Corporation", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "SO", "name": "Southern Company", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "VST", "name": "Vistra Corp.", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "WEC", "name": "WEC Energy Group", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "ATO", "name": "Atmos Energy", "sector": "Utilities", "industry": "Gas Utilities"},
    {"ticker": "AES", "name": "AES Corporation", "sector": "Utilities", "industry": "Independent Power Producers & Energy Traders"},
    {"ticker": "NRG", "name": "NRG Energy", "sector": "Utilities", "industry": "Independent Power Producers & Energy Traders"},
    {"ticker": "AEE", "name": "Ameren", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "CMS", "name": "CMS Energy", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "CNP", "name": "CenterPoint Energy", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "D", "name": "Dominion Energy", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "DTE", "name": "DTE Energy", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "ED", "name": "Consolidated Edison", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "NEE", "name": "NextEra Energy", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "NI", "name": "NiSource", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "PCG", "name": "PG&E Corporation", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "PNW", "name": "Pinnacle West Capital", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "SRE", "name": "Sempra", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "XEL", "name": "Xcel Energy", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "AWK", "name": "American Water Works", "sector": "Utilities", "industry": "Water Utilities"},

    # ── ETFs (not individual companies, kept for the quick-analysis search) ──
    {"ticker": "SPY",   "name": "S&P 500 ETF",        "sector": "ETF",                     "industry": "ETF"},
    {"ticker": "QQQ",   "name": "Nasdaq 100 ETF",     "sector": "ETF",                     "industry": "ETF"},
    {"ticker": "VTI",   "name": "Total Market ETF",   "sector": "ETF",                     "industry": "ETF"},
    {"ticker": "GLD",   "name": "Gold ETF",           "sector": "ETF",                     "industry": "ETF"},
    {"ticker": "ARKK",  "name": "ARK Innovation ETF", "sector": "ETF",                     "industry": "ETF"},
    {"ticker": "IWM",   "name": "Russell 2000 ETF",   "sector": "ETF",                     "industry": "ETF"},
    {"ticker": "XLK",   "name": "Tech Sector ETF",    "sector": "ETF",                     "industry": "ETF"},
    {"ticker": "XLF",   "name": "Financial ETF",      "sector": "ETF",                     "industry": "ETF"},
    {"ticker": "XLV",   "name": "Healthcare ETF",     "sector": "ETF",                     "industry": "ETF"},
    {"ticker": "XLE",   "name": "Energy ETF",         "sector": "ETF",                     "industry": "ETF"},

    # ── High-growth / speculative — real companies genuinely outside the S&P 500
    # (foreign ADRs, recent IPOs, not-yet-index-eligible) — kept so the quick-
    # analysis search and Oportunidades can still surface them.
    {"ticker": "NET",   "name": "Cloudflare",         "sector": "Technology",             "industry": "Software - Infrastructure"},
    {"ticker": "SHOP",  "name": "Shopify",            "sector": "Technology",             "industry": "Software - Application"},
    {"ticker": "SNOW",  "name": "Snowflake",          "sector": "Technology",             "industry": "Software - Application"},
    {"ticker": "TSM",   "name": "TSMC",               "sector": "Technology",             "industry": "Semiconductors"},
    {"ticker": "ARM",   "name": "Arm Holdings",       "sector": "Technology",             "industry": "Semiconductors"},
    {"ticker": "ENPH",  "name": "Enphase Energy",     "sector": "Technology",             "industry": "Solar"},
    {"ticker": "SNAP",  "name": "Snap",               "sector": "Communication Services", "industry": "Internet Content & Information"},
    {"ticker": "PINS",  "name": "Pinterest",          "sector": "Communication Services", "industry": "Internet Content & Information"},
    {"ticker": "RBLX",  "name": "Roblox",             "sector": "Communication Services", "industry": "Electronic Gaming & Multimedia"},
    {"ticker": "SPOT",  "name": "Spotify",            "sector": "Communication Services", "industry": "Entertainment"},
    {"ticker": "MELI",  "name": "MercadoLibre",       "sector": "Consumer Discretionary", "industry": "Internet Retail"},
    {"ticker": "BABA",  "name": "Alibaba",            "sector": "Consumer Discretionary", "industry": "Internet Retail"},
    {"ticker": "RIVN",  "name": "Rivian",             "sector": "Consumer Discretionary", "industry": "Auto Manufacturers"},
    {"ticker": "NVO",   "name": "Novo Nordisk",       "sector": "Healthcare",              "industry": "Drug Manufacturers - General"},
    {"ticker": "AZN",   "name": "AstraZeneca",        "sector": "Healthcare",              "industry": "Drug Manufacturers - General"},
    {"ticker": "BE",    "name": "Bloom Energy",       "sector": "Industrials",             "industry": "Electrical Equipment & Parts"},
    {"ticker": "PLUG",  "name": "Plug Power",         "sector": "Industrials",             "industry": "Electrical Equipment & Parts"},
    {"ticker": "RUN",   "name": "Sunrun",             "sector": "Industrials",             "industry": "Solar"},
    {"ticker": "NOVA",  "name": "Sunnova Energy",     "sector": "Industrials",             "industry": "Solar"},
    {"ticker": "IONQ",  "name": "IonQ",               "sector": "Technology",              "industry": "Computer Hardware"},
    {"ticker": "RGTI",  "name": "Rigetti Computing",  "sector": "Technology",              "industry": "Computer Hardware"},
    {"ticker": "AI",    "name": "C3.ai",              "sector": "Technology",              "industry": "Software - Application"},
    {"ticker": "BBAI",  "name": "BigBear.ai",         "sector": "Technology",              "industry": "Software - Application"},
    {"ticker": "AFRM",  "name": "Affirm",             "sector": "Financials",              "industry": "Credit Services"},
    {"ticker": "UPST",  "name": "Upstart",            "sector": "Financials",              "industry": "Credit Services"},
    {"ticker": "SOFI",  "name": "SoFi Technologies",  "sector": "Financials",              "industry": "Credit Services"},
    {"ticker": "RKLB",  "name": "Rocket Lab",         "sector": "Industrials",             "industry": "Aerospace & Defense"},
    {"ticker": "JOBY",  "name": "Joby Aviation",      "sector": "Industrials",             "industry": "Aerospace & Defense"},
    {"ticker": "ACHR",  "name": "Archer Aviation",    "sector": "Industrials",             "industry": "Aerospace & Defense"},
    {"ticker": "RXRX",  "name": "Recursion Pharma",   "sector": "Healthcare",              "industry": "Biotechnology"},
    {"ticker": "BEAM",  "name": "Beam Therapeutics",  "sector": "Healthcare",              "industry": "Biotechnology"},
    {"ticker": "NTLA",  "name": "Intellia Therapeutics","sector": "Healthcare",            "industry": "Biotechnology"},
    {"ticker": "HIMS",  "name": "Hims & Hers Health", "sector": "Healthcare",              "industry": "Health Information Services"},
    {"ticker": "CELH",  "name": "Celsius Holdings",   "sector": "Consumer Staples",        "industry": "Beverages - Non-Alcoholic"},
    {"ticker": "DUOL",  "name": "Duolingo",           "sector": "Technology",              "industry": "Software - Application"},
    {"ticker": "CAVA",  "name": "CAVA Group",         "sector": "Consumer Discretionary",  "industry": "Restaurants"},
    {"ticker": "RDDT",  "name": "Reddit",             "sector": "Communication Services",  "industry": "Internet Content & Information"},
    {"ticker": "MSTR",  "name": "MicroStrategy",      "sector": "Technology",              "industry": "Software - Application"},
    {"ticker": "MARA",  "name": "MARA Holdings",      "sector": "Financials",              "industry": "Capital Markets"},

    # ════════════════════════════════════════════════════════════════════
    # S&P 400 MidCap expansion (Diego, 2026-08-19: "expandirnos a más
    # empresas de las que ya están" — mid-caps/extended Nasdaq beyond the
    # S&P 500 above). Wikipedia's "List of S&P 400 companies" for tickers/
    # GICS sector+sub-industry, but every ticker below was cross-checked
    # against a live Finnhub company-profile lookup (name overwritten with
    # Finnhub's own, ticker dropped if it didn't resolve at all) rather than
    # trusting the Wikipedia transcription outright — that pass caught and
    # fixed several real transcription errors (e.g. a truncated "PNF" that
    # should have been "PNFP"). GICS sector labels mapped onto this file's
    # existing labels the same way the S&P 500 list above already does
    # (Information Technology -> Technology, Health Care -> Healthcare).
    # Same cost-scaling reasoning as the S&P 500 expansion's own comment at
    # the top of this file applies here too — AI enrichment cost stays flat
    # (bounded by _MAX_PER_SECTOR × sector count in undervalued_screener_
    # service.py, not raw universe size); only the deterministic per-ticker
    # scan (Finnhub/FMP/yfinance calls, already bounded-concurrency) scales
    # with this. Regenerate/re-verify periodically, same as the S&P 500 list.
    # ════════════════════════════════════════════════════════════════════
    # ──── Communication Services (S&P 400 MidCap) ────
    {"ticker": "NXST", "name": "Nexstar Media Group Inc", "sector": "Communication Services", "industry": "Broadcasting"},
    {"ticker": "NYT", "name": "New York Times Co", "sector": "Communication Services", "industry": "Publishing"},
    {"ticker": "ROKU", "name": "Roku Inc", "sector": "Communication Services", "industry": "Movies & Entertainment"},
    {"ticker": "SIRI", "name": "Sirius XM Holdings Inc", "sector": "Communication Services", "industry": "Broadcasting"},
    {"ticker": "ZETA", "name": "Zeta Global Holdings Corp", "sector": "Communication Services", "industry": "Internet Services & Infrastructure"},
    # ──── Consumer Discretionary (S&P 400 MidCap) ────
    {"ticker": "ALV", "name": "Autoliv Inc", "sector": "Consumer Discretionary", "industry": "Automotive Parts & Equipment"},
    {"ticker": "AN", "name": "AutoNation Inc", "sector": "Consumer Discretionary", "industry": "Automotive Retail"},
    {"ticker": "ANF", "name": "Abercrombie & Fitch Co", "sector": "Consumer Discretionary", "industry": "Apparel Retail"},
    {"ticker": "ARMK", "name": "Aramark", "sector": "Consumer Discretionary", "industry": "Distributors"},
    {"ticker": "BBWI", "name": "Bath & Body Works Inc", "sector": "Consumer Discretionary", "industry": "Other Specialty Retail"},
    {"ticker": "BC", "name": "Brunswick Corp", "sector": "Consumer Discretionary", "industry": "Leisure Products"},
    {"ticker": "BROS", "name": "Dutch Bros Inc", "sector": "Consumer Discretionary", "industry": "Restaurants"},
    {"ticker": "BURL", "name": "Burlington Stores Inc", "sector": "Consumer Discretionary", "industry": "Apparel Retail"},
    {"ticker": "BWA", "name": "Borgwarner Inc", "sector": "Consumer Discretionary", "industry": "Automotive Parts & Equipment"},
    {"ticker": "BYD", "name": "Boyd Gaming Corp", "sector": "Consumer Discretionary", "industry": "Casinos & Gaming"},
    {"ticker": "CHDN", "name": "Churchill Downs Inc", "sector": "Consumer Discretionary", "industry": "Casinos & Gaming"},
    {"ticker": "CHH", "name": "Choice Hotels International Inc", "sector": "Consumer Discretionary", "industry": "Hotels, Resorts & Cruise Lines"},
    {"ticker": "CHWY", "name": "Chewy Inc", "sector": "Consumer Discretionary", "industry": "Other Specialty Retail"},
    {"ticker": "COLM", "name": "Columbia Sportswear Co", "sector": "Consumer Discretionary", "industry": "Apparel, Accessories & Luxury Goods"},
    {"ticker": "CPRI", "name": "Capri Holdings Ltd", "sector": "Consumer Discretionary", "industry": "Apparel, Accessories & Luxury Goods"},
    {"ticker": "CROX", "name": "Crocs Inc", "sector": "Consumer Discretionary", "industry": "Footwear"},
    {"ticker": "DKS", "name": "DICK'S Sporting Goods Inc", "sector": "Consumer Discretionary", "industry": "Specialty Stores"},
    {"ticker": "FIVE", "name": "Five Below Inc", "sector": "Consumer Discretionary", "industry": "Specialty Stores"},
    {"ticker": "FND", "name": "Floor & Decor Holdings Inc", "sector": "Consumer Discretionary", "industry": "Home Improvement Retail"},
    {"ticker": "GAP", "name": "Gap Inc", "sector": "Consumer Discretionary", "industry": "Apparel Retail"},
    {"ticker": "GHC", "name": "Graham Holdings Co", "sector": "Consumer Discretionary", "industry": "Education Services"},
    {"ticker": "GME", "name": "GameStop Corp", "sector": "Consumer Discretionary", "industry": "Computer & Electronics Retail"},
    {"ticker": "GNTX", "name": "Gentex Corp", "sector": "Consumer Discretionary", "industry": "Automotive Parts & Equipment"},
    {"ticker": "H", "name": "Hyatt Hotels Corp", "sector": "Consumer Discretionary", "industry": "Hotels, Resorts & Cruise Lines"},
    {"ticker": "HGV", "name": "Hilton Grand Vacations Inc", "sector": "Consumer Discretionary", "industry": "Hotels, Resorts & Cruise Lines"},
    {"ticker": "HOG", "name": "Harley-Davidson Inc", "sector": "Consumer Discretionary", "industry": "Motorcycle Manufacturers"},
    {"ticker": "HRB", "name": "H & R Block Inc", "sector": "Consumer Discretionary", "industry": "Specialized Consumer Services"},
    {"ticker": "KBH", "name": "KB Home", "sector": "Consumer Discretionary", "industry": "Homebuilding"},
    {"ticker": "LAD", "name": "Lithia Motors Inc", "sector": "Consumer Discretionary", "industry": "Automotive Retail"},
    {"ticker": "LEA", "name": "Lear Corp", "sector": "Consumer Discretionary", "industry": "Automotive Parts & Equipment"},
    {"ticker": "LOPE", "name": "Grand Canyon Education Inc", "sector": "Consumer Discretionary", "industry": "Education Services"},
    {"ticker": "M", "name": "Macy's Inc", "sector": "Consumer Discretionary", "industry": "Broadline Retail"},
    {"ticker": "MAT", "name": "Mattel Inc", "sector": "Consumer Discretionary", "industry": "Leisure Products"},
    {"ticker": "MTN", "name": "Vail Resorts Inc", "sector": "Consumer Discretionary", "industry": "Hotels, Resorts & Cruise Lines"},
    {"ticker": "MUSA", "name": "Murphy USA Inc", "sector": "Consumer Discretionary", "industry": "Automotive Retail"},
    {"ticker": "OLLI", "name": "Ollie's Bargain Outlet Holdings Inc", "sector": "Consumer Discretionary", "industry": "Broadline Retail"},
    {"ticker": "PAG", "name": "Penske Automotive Group Inc", "sector": "Consumer Discretionary", "industry": "Automotive Retail"},
    {"ticker": "PII", "name": "Polaris Inc", "sector": "Consumer Discretionary", "industry": "Leisure Products"},
    {"ticker": "PLNT", "name": "Planet Fitness Inc", "sector": "Consumer Discretionary", "industry": "Specialty Stores"},
    {"ticker": "PVH", "name": "PVH Corp", "sector": "Consumer Discretionary", "industry": "Apparel, Accessories & Luxury Goods"},
    {"ticker": "RH", "name": "RH", "sector": "Consumer Discretionary", "industry": "Homefurnishing Retail"},
    {"ticker": "SCI", "name": "Service Corporation International", "sector": "Consumer Discretionary", "industry": "Specialized Consumer Services"},
    {"ticker": "SN", "name": "Sharkninja Inc", "sector": "Consumer Discretionary", "industry": "Household Appliances"},
    {"ticker": "THO", "name": "Thor Industries Inc", "sector": "Consumer Discretionary", "industry": "Leisure Products"},
    {"ticker": "TNL", "name": "Travel + Leisure Co", "sector": "Consumer Discretionary", "industry": "Hotels, Resorts & Cruise Lines"},
    {"ticker": "TOL", "name": "Toll Brothers Inc", "sector": "Consumer Discretionary", "industry": "Homebuilding"},
    {"ticker": "TXRH", "name": "Texas Roadhouse Inc", "sector": "Consumer Discretionary", "industry": "Restaurants"},
    {"ticker": "VC", "name": "Visteon Corp", "sector": "Consumer Discretionary", "industry": "Automotive Parts & Equipment"},
    {"ticker": "VFC", "name": "VF Corp", "sector": "Consumer Discretionary", "industry": "Apparel, Accessories & Luxury Goods"},
    {"ticker": "WEYS", "name": "WEYCO Group Inc", "sector": "Consumer Discretionary", "industry": "Footwear"},
    # ──── Consumer Staples (S&P 400 MidCap) ────
    {"ticker": "ACI", "name": "Albertsons Companies Inc", "sector": "Consumer Staples", "industry": "Food Retail"},
    {"ticker": "BJ", "name": "BJ's Wholesale Club Holdings Inc", "sector": "Consumer Staples", "industry": "Consumer Staples Merchandise Retail"},
    {"ticker": "CART", "name": "Maplebear Inc", "sector": "Consumer Staples", "industry": "Food Retail"},
    {"ticker": "COKE", "name": "Coca-Cola Consolidated Inc", "sector": "Consumer Staples", "industry": "Soft Drinks & Non-alcoholic Beverages"},
    {"ticker": "DAR", "name": "Darling Ingredients Inc", "sector": "Consumer Staples", "industry": "Agricultural Products & Services"},
    {"ticker": "ELF", "name": "elf Beauty Inc", "sector": "Consumer Staples", "industry": "Personal Care Products"},
    {"ticker": "INGR", "name": "Ingredion Inc", "sector": "Consumer Staples", "industry": "Agricultural Products & Services"},
    {"ticker": "PFGC", "name": "Performance Food Group Co", "sector": "Consumer Staples", "industry": "Food Distributors"},
    {"ticker": "POST", "name": "Post Holdings Inc", "sector": "Consumer Staples", "industry": "Packaged Foods & Meats"},
    {"ticker": "PPC", "name": "Pilgrims Pride Corp", "sector": "Consumer Staples", "industry": "Packaged Foods & Meats"},
    {"ticker": "SAM", "name": "Boston Beer Company Inc", "sector": "Consumer Staples", "industry": "Brewers"},
    {"ticker": "SFM", "name": "Sprouts Farmers Market Inc", "sector": "Consumer Staples", "industry": "Food Retail"},
    {"ticker": "USFD", "name": "US Foods Holding Corp", "sector": "Consumer Staples", "industry": "Food Distributors"},
    {"ticker": "WMK", "name": "Weis Markets Inc", "sector": "Consumer Staples", "industry": "Food Retail"},
    # ──── Energy (S&P 400 MidCap) ────
    {"ticker": "AM", "name": "Antero Midstream Corp", "sector": "Energy", "industry": "Oil & Gas Storage & Transportation"},
    {"ticker": "AR", "name": "Antero Resources Corp", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "CHRD", "name": "Chord Energy Corp", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "CNX", "name": "CNX Resources Corp", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "DINO", "name": "HF Sinclair Corp", "sector": "Energy", "industry": "Oil & Gas Refining & Marketing"},
    {"ticker": "DTM", "name": "DT Midstream Inc", "sector": "Energy", "industry": "Oil & Gas Storage & Transportation"},
    {"ticker": "FTI", "name": "TechnipFMC PLC", "sector": "Energy", "industry": "Oil & Gas Equipment & Services"},
    {"ticker": "MTDR", "name": "Matador Resources Co", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "MUR", "name": "Murphy Oil Corp", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "NOV", "name": "Nov Inc", "sector": "Energy", "industry": "Oil & Gas Equipment & Services"},
    {"ticker": "OVV", "name": "Ovintiv Inc", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "PBF", "name": "PBF Energy Inc", "sector": "Energy", "industry": "Oil & Gas Refining & Marketing"},
    {"ticker": "PR", "name": "Permian Resources Corp", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "RRC", "name": "Range Resources Corp", "sector": "Energy", "industry": "Oil & Gas Exploration & Production"},
    {"ticker": "VAL", "name": "Valaris Ltd", "sector": "Energy", "industry": "Oil & Gas Drilling"},
    {"ticker": "VNOM", "name": "Viper Energy Inc", "sector": "Energy", "industry": "Oil & Gas Storage & Transportation"},
    # ──── Financials (S&P 400 MidCap) ────
    {"ticker": "AFG", "name": "American Financial Group Inc", "sector": "Financials", "industry": "Multi-line Insurance"},
    {"ticker": "ALLY", "name": "Ally Financial Inc", "sector": "Financials", "industry": "Consumer Finance"},
    {"ticker": "AMG", "name": "Affiliated Managers Group Inc", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "ASB", "name": "Associated Banc-Corp", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "BHF", "name": "Brighthouse Financial Inc", "sector": "Financials", "industry": "Life & Health Insurance"},
    {"ticker": "CBSH", "name": "Commerce Bancshares Inc", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "CFR", "name": "Cullen/Frost Bankers Inc", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "CG", "name": "Carlyle Group Inc", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "CNO", "name": "CNO Financial Group Inc", "sector": "Financials", "industry": "Life & Health Insurance"},
    {"ticker": "COLB", "name": "Columbia Banking System Inc", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "CRBG", "name": "Corebridge Financial Inc", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "EEFT", "name": "Euronet Worldwide Inc", "sector": "Financials", "industry": "Transaction & Payment Processing Services"},
    {"ticker": "EQH", "name": "Equitable Holdings Inc", "sector": "Financials", "industry": "Diversified Financial Services"},
    {"ticker": "ESNT", "name": "Essent Group Ltd", "sector": "Financials", "industry": "Commercial & Residential Mortgage Finance"},
    {"ticker": "EVR", "name": "Evercore Inc", "sector": "Financials", "industry": "Investment Banking & Brokerage"},
    {"ticker": "EWBC", "name": "East West Bancorp Inc", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "FAF", "name": "First American Financial Corp", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "FCFS", "name": "Firstcash Holdings Inc", "sector": "Financials", "industry": "Consumer Finance"},
    {"ticker": "FFIN", "name": "First Financial Bankshares Inc", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "FHI", "name": "Federated Hermes Inc", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "FHN", "name": "First Horizon Corp", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "FLG", "name": "Flagstar Bank NA", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "FNB", "name": "FNB Corp", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "FNF", "name": "Fidelity National Financial Inc", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "FOUR", "name": "Shift4 Payments, Inc", "sector": "Financials", "industry": "Transaction & Payment Processing Services"},
    {"ticker": "GBCI", "name": "Glacier Bancorp Inc", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "HLI", "name": "Houlihan Lokey Inc", "sector": "Financials", "industry": "Investment Banking & Brokerage"},
    {"ticker": "HLNE", "name": "Hamilton Lane Inc", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "HOMB", "name": "Home BancShares Inc", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "HWC", "name": "Hancock Whitney Corp", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "IBOC", "name": "International Bancshares Corp", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "JEF", "name": "Jefferies Financial Group Inc", "sector": "Financials", "industry": "Multi-Sector Holdings"},
    {"ticker": "KNSL", "name": "Kinsale Capital Group Inc", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "MORN", "name": "Morningstar Inc", "sector": "Financials", "industry": "Financial Exchanges & Data"},
    {"ticker": "MTG", "name": "MGIC Investment Corp", "sector": "Financials", "industry": "Reinsurance"},
    {"ticker": "NLY", "name": "Annaly Capital Management Inc", "sector": "Financials", "industry": "Mortgage REITs"},
    {"ticker": "ONB", "name": "Old National Bancorp", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "ORI", "name": "Old Republic International Corp", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "OZK", "name": "Bank Ozk", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "PB", "name": "Prosperity Bancshares, Inc", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "PNFP", "name": "Pinnacle Financial Partners Inc", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "PRI", "name": "Primerica Inc", "sector": "Financials", "industry": "Life & Health Insurance"},
    {"ticker": "RGA", "name": "Reinsurance Group of America Inc", "sector": "Financials", "industry": "Reinsurance"},
    {"ticker": "RLI", "name": "RLI Corp", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "RNR", "name": "Renaissancere Holdings Ltd", "sector": "Financials", "industry": "Reinsurance"},
    {"ticker": "RYAN", "name": "Ryan Specialty Holdings Inc", "sector": "Financials", "industry": "Insurance Brokers"},
    {"ticker": "SEIC", "name": "SEI Investments Co", "sector": "Financials", "industry": "Asset Management & Custody Banks"},
    {"ticker": "SF", "name": "Stifel Financial Corp", "sector": "Financials", "industry": "Investment Banking & Brokerage"},
    {"ticker": "SIGI", "name": "Selective Insurance Group Inc", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "SLM", "name": "SLM Corp", "sector": "Financials", "industry": "Consumer Finance"},
    {"ticker": "SSB", "name": "SouthState Bank Corp", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "STWD", "name": "Starwood Property Trust Inc", "sector": "Financials", "industry": "Mortgage REITs"},
    {"ticker": "TCBI", "name": "Texas Capital Bancshares Inc", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "THG", "name": "Hanover Insurance Group Inc", "sector": "Financials", "industry": "Property & Casualty Insurance"},
    {"ticker": "TOST", "name": "Toast Inc", "sector": "Financials", "industry": "Transaction & Payment Processing Services"},
    {"ticker": "UBSI", "name": "United Bankshares Inc", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "UMBF", "name": "UMB Financial Corp", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "UNM", "name": "Unum Group", "sector": "Financials", "industry": "Life & Health Insurance"},
    {"ticker": "VLY", "name": "Valley National Bancorp", "sector": "Financials", "industry": "Regional Banks"},
    {"ticker": "WTFC", "name": "Wintrust Financial Corp", "sector": "Financials", "industry": "Regional Banks"},
    # ──── Healthcare (S&P 400 MidCap) ────
    {"ticker": "ARWR", "name": "Arrowhead Pharmaceuticals Inc", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "AVTR", "name": "Avantor Inc", "sector": "Healthcare", "industry": "Life Sciences Tools & Services"},
    {"ticker": "BIO", "name": "Bio Rad Laboratories Inc", "sector": "Healthcare", "industry": "Life Sciences Tools & Services"},
    {"ticker": "BMRN", "name": "BioMarin Pharmaceutical Inc", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "BRKR", "name": "Bruker Corp", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "BTSG", "name": "Brightspring Health Services Inc", "sector": "Healthcare", "industry": "Health Care Services"},
    {"ticker": "CHE", "name": "Chemed Corp", "sector": "Healthcare", "industry": "Health Care Services"},
    {"ticker": "CYTK", "name": "Cytokinetics Inc", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "DOCS", "name": "Doximity Inc", "sector": "Healthcare", "industry": "Health Care Technology"},
    {"ticker": "EHC", "name": "Encompass Health Corp", "sector": "Healthcare", "industry": "Health Care Facilities"},
    {"ticker": "ELAN", "name": "Elanco Animal Health Inc", "sector": "Healthcare", "industry": "Pharmaceuticals"},
    {"ticker": "ENSG", "name": "Ensign Group Inc", "sector": "Healthcare", "industry": "Health Care Facilities"},
    {"ticker": "EXEL", "name": "Exelixis Inc", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "GMED", "name": "Globus Medical Inc", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "HAE", "name": "Haemonetics Corp", "sector": "Healthcare", "industry": "Health Care Supplies"},
    {"ticker": "HALO", "name": "Halozyme Therapeutics Inc", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "HQY", "name": "Healthequity Inc", "sector": "Healthcare", "industry": "Managed Health Care"},
    {"ticker": "ILMN", "name": "Illumina Inc", "sector": "Healthcare", "industry": "Life Sciences Tools & Services"},
    {"ticker": "JAZZ", "name": "Jazz Pharmaceuticals PLC", "sector": "Healthcare", "industry": "Pharmaceuticals"},
    {"ticker": "KRYS", "name": "Krystal Biotech Inc", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "LIVN", "name": "LivaNova PLC", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "LNTH", "name": "Lantheus Holdings Inc", "sector": "Healthcare", "industry": "Health Care Supplies"},
    {"ticker": "MEDP", "name": "Medpace Holdings Inc", "sector": "Healthcare", "industry": "Life Sciences Tools & Services"},
    {"ticker": "MOH", "name": "Molina Healthcare Inc", "sector": "Healthcare", "industry": "Managed Health Care"},
    {"ticker": "NBIX", "name": "Neurocrine Biosciences Inc", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "NVST", "name": "Envista Holdings Corp", "sector": "Healthcare", "industry": "Health Care Supplies"},
    {"ticker": "OPCH", "name": "Option Care Health Inc", "sector": "Healthcare", "industry": "Health Care Facilities"},
    {"ticker": "PEN", "name": "Penumbra Inc", "sector": "Healthcare", "industry": "Health Care Equipment"},
    {"ticker": "RGEN", "name": "Repligen Corp", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "ROIV", "name": "Roivant Sciences Ltd", "sector": "Healthcare", "industry": "Biotechnology"},
    {"ticker": "SHC", "name": "Sotera Health Co", "sector": "Healthcare", "industry": "Health Care Services"},
    {"ticker": "THC", "name": "Tenet Healthcare Corp", "sector": "Healthcare", "industry": "Health Care Facilities"},
    {"ticker": "UTHR", "name": "United Therapeutics Corp", "sector": "Healthcare", "industry": "Biotechnology"},
    # ──── Industrials (S&P 400 MidCap) ────
    {"ticker": "AAL", "name": "American Airlines Group Inc", "sector": "Industrials", "industry": "Passenger Airlines"},
    {"ticker": "AAON", "name": "Aaon Inc", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "ACM", "name": "AECOM", "sector": "Industrials", "industry": "Construction & Engineering"},
    {"ticker": "AGCO", "name": "AGCO Corp", "sector": "Industrials", "industry": "Agricultural & Farm Machinery"},
    {"ticker": "AIT", "name": "Applied Industrial Technologies Inc", "sector": "Industrials", "industry": "Trading Companies & Distributors"},
    {"ticker": "ALK", "name": "Alaska Air Group Inc", "sector": "Industrials", "industry": "Passenger Airlines"},
    {"ticker": "ALSN", "name": "Allison Transmission Holdings Inc", "sector": "Industrials", "industry": "Construction Machinery & Heavy Transportation Equipment"},
    {"ticker": "APG", "name": "APi Group Corp", "sector": "Industrials", "industry": "Construction & Engineering"},
    {"ticker": "ATI", "name": "ATI Inc", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "AVAV", "name": "AeroVironment Inc", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "AYI", "name": "Acuity Inc", "sector": "Industrials", "industry": "Electrical Components & Equipment"},
    {"ticker": "BAH", "name": "Booz Allen Hamilton Holding Corp", "sector": "Industrials", "industry": "Research & Consulting Services"},
    {"ticker": "BCO", "name": "Brinks Co", "sector": "Industrials", "industry": "Security & Alarm Services"},
    {"ticker": "BWXT", "name": "BWX Technologies Inc", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "CACI", "name": "CACI International Inc", "sector": "Industrials", "industry": "Diversified Support Services"},
    {"ticker": "CAR", "name": "Avis Budget Group Inc", "sector": "Industrials", "industry": "Passenger Ground Transportation"},
    {"ticker": "CLH", "name": "Clean Harbors Inc", "sector": "Industrials", "industry": "Environmental & Facilities Services"},
    {"ticker": "CNH", "name": "CNH Industrial NV", "sector": "Industrials", "industry": "Agricultural & Farm Machinery"},
    {"ticker": "CNM", "name": "Core & Main Inc", "sector": "Industrials", "industry": "Trading Companies & Distributors"},
    {"ticker": "CR", "name": "Crane Co", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "CRS", "name": "Carpenter Technology Corp", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "CSL", "name": "Carlisle Companies Inc", "sector": "Industrials", "industry": "Industrial Conglomerates"},
    {"ticker": "CW", "name": "Curtiss-Wright Corp", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "DCI", "name": "Donaldson Company Inc", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "DY", "name": "Dycom Industries Inc", "sector": "Industrials", "industry": "Construction & Engineering"},
    {"ticker": "ENS", "name": "EnerSys", "sector": "Industrials", "industry": "Electrical Components & Equipment"},
    {"ticker": "ESAB", "name": "ESAB Corp", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "EXLS", "name": "Exlservice Holdings Inc", "sector": "Industrials", "industry": "Data Processing & Outsourced Services"},
    {"ticker": "EXPO", "name": "Exponent Inc", "sector": "Industrials", "industry": "Research & Consulting Services"},
    {"ticker": "FBIN", "name": "Fortune Brands Innovations Inc", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "FCN", "name": "FTI Consulting Inc", "sector": "Industrials", "industry": "Research & Consulting Services"},
    {"ticker": "FLR", "name": "Fluor Corp", "sector": "Industrials", "industry": "Construction & Engineering"},
    {"ticker": "FLS", "name": "Flowserve Corp", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "G", "name": "Genpact Ltd", "sector": "Industrials", "industry": "Data Processing & Outsourced Services"},
    {"ticker": "GATX", "name": "GATX Corp", "sector": "Industrials", "industry": "Construction Machinery & Heavy Transportation Equipment"},
    {"ticker": "GGG", "name": "Graco Inc", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "GXO", "name": "GXO Logistics Inc", "sector": "Industrials", "industry": "Air Freight & Logistics"},
    {"ticker": "HXL", "name": "Hexcel Corp", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "IESC", "name": "IES Holdings Inc", "sector": "Industrials", "industry": "Construction & Engineering"},
    {"ticker": "ITT", "name": "ITT Inc", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "KBR", "name": "KBR Inc", "sector": "Industrials", "industry": "Diversified Support Services"},
    {"ticker": "KEX", "name": "Kirby Corp", "sector": "Industrials", "industry": "Marine Transportation"},
    {"ticker": "KNX", "name": "Knight-Swift Transportation Holdings Inc", "sector": "Industrials", "industry": "Cargo Ground Transportation"},
    {"ticker": "KTOS", "name": "Kratos Defense and Security Solutions Inc", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "LECO", "name": "Lincoln Electric Holdings Inc", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "LPX", "name": "Louisiana-Pacific Corp", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "LSTR", "name": "Landstar System Inc", "sector": "Industrials", "industry": "Cargo Ground Transportation"},
    {"ticker": "MIDD", "name": "Middleby Corp", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "MLI", "name": "Mueller Industries Inc", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "MMS", "name": "Maximus Inc", "sector": "Industrials", "industry": "Data Processing & Outsourced Services"},
    {"ticker": "MSA", "name": "MSA Safety Inc", "sector": "Industrials", "industry": "Office Services & Supplies"},
    {"ticker": "MSM", "name": "MSC Industrial Direct Co Inc", "sector": "Industrials", "industry": "Trading Companies & Distributors"},
    {"ticker": "MTZ", "name": "MasTec Inc", "sector": "Industrials", "industry": "Construction & Engineering"},
    {"ticker": "NVT", "name": "nVent Electric PLC", "sector": "Industrials", "industry": "Electrical Components & Equipment"},
    {"ticker": "OC", "name": "Owens Corning", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "OSK", "name": "Oshkosh Corp", "sector": "Industrials", "industry": "Construction Machinery & Heavy Transportation Equipment"},
    {"ticker": "PCTY", "name": "Paylocity Holding Corp", "sector": "Industrials", "industry": "Human Resource & Employment Services"},
    {"ticker": "PSN", "name": "Parsons Corp", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "R", "name": "Ryder System Inc", "sector": "Industrials", "industry": "Cargo Ground Transportation"},
    {"ticker": "RBA", "name": "RB Global Inc", "sector": "Industrials", "industry": "Diversified Support Services"},
    {"ticker": "RBC", "name": "RBC Bearings Inc", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "RRX", "name": "Regal Rexnord Corp", "sector": "Industrials", "industry": "Electrical Components & Equipment"},
    {"ticker": "SAIA", "name": "Saia Inc", "sector": "Industrials", "industry": "Cargo Ground Transportation"},
    {"ticker": "SAIC", "name": "Science Applications International Corp", "sector": "Industrials", "industry": "Diversified Support Services"},
    {"ticker": "SARO", "name": "StandardAero, Inc.", "sector": "Industrials", "industry": "Aerospace & Defense"},
    {"ticker": "SPXC", "name": "SPX Technologies Inc", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "SSD", "name": "Simpson Manufacturing Co Inc", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "ST", "name": "Sensata Technologies Holding PLC", "sector": "Industrials", "industry": "Electrical Components & Equipment"},
    {"ticker": "STRL", "name": "Sterling Infrastructure Inc", "sector": "Industrials", "industry": "Construction & Engineering"},
    {"ticker": "TEX", "name": "Terex Corp", "sector": "Industrials", "industry": "Construction Machinery & Heavy Transportation Equipment"},
    {"ticker": "TKR", "name": "Timken Co", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "TREX", "name": "Trex Company Inc", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "TRU", "name": "TransUnion", "sector": "Industrials", "industry": "Research & Consulting Services"},
    {"ticker": "TTC", "name": "Toro Co", "sector": "Industrials", "industry": "Agricultural & Farm Machinery"},
    {"ticker": "TTEK", "name": "Tetra Tech Inc", "sector": "Industrials", "industry": "Construction & Engineering"},
    {"ticker": "UFPI", "name": "UFP Industries Inc", "sector": "Industrials", "industry": "Building Products"},
    {"ticker": "VMI", "name": "Valmont Industries Inc", "sector": "Industrials", "industry": "Industrial Machinery & Supplies & Components"},
    {"ticker": "WNC", "name": "Wabash National Corp", "sector": "Industrials", "industry": "Construction Machinery & Heavy Transportation Equipment"},
    {"ticker": "XPO", "name": "XPO Inc", "sector": "Industrials", "industry": "Air Freight & Logistics"},
    # ──── Materials (S&P 400 MidCap) ────
    {"ticker": "AA", "name": "Alcoa Corp", "sector": "Materials", "industry": "Aluminum"},
    {"ticker": "ASH", "name": "Ashland Inc", "sector": "Materials", "industry": "Diversified Chemicals"},
    {"ticker": "ATR", "name": "Aptargroup Inc", "sector": "Materials", "industry": "Metal, Glass & Plastic Containers"},
    {"ticker": "AVNT", "name": "Avient Corp", "sector": "Materials", "industry": "Specialty Chemicals"},
    {"ticker": "AXTA", "name": "Axalta Coating Systems Ltd", "sector": "Materials", "industry": "Specialty Chemicals"},
    {"ticker": "CBT", "name": "Cabot Corp", "sector": "Materials", "industry": "Diversified Chemicals"},
    {"ticker": "CCK", "name": "Crown Holdings Inc", "sector": "Materials", "industry": "Paper & Plastic Packaging Products & Materials"},
    {"ticker": "CDE", "name": "Coeur Mining, Inc", "sector": "Materials", "industry": "Gold"},
    {"ticker": "CLF", "name": "Cleveland-Cliffs Inc", "sector": "Materials", "industry": "Steel"},
    {"ticker": "CMC", "name": "Commercial Metals Co", "sector": "Materials", "industry": "Steel"},
    {"ticker": "EXP", "name": "Eagle Materials Inc", "sector": "Materials", "industry": "Construction Materials"},
    {"ticker": "GEF", "name": "Greif Inc", "sector": "Materials", "industry": "Metal, Glass & Plastic Containers"},
    {"ticker": "GPK", "name": "Graphic Packaging Holding Co", "sector": "Materials", "industry": "Paper & Plastic Packaging Products & Materials"},
    {"ticker": "HL", "name": "Hecla Mining Co", "sector": "Materials", "industry": "Silver"},
    {"ticker": "KNF", "name": "Knife River Corp", "sector": "Materials", "industry": "Construction Materials"},
    {"ticker": "MP", "name": "MP Materials Corp", "sector": "Materials", "industry": "Diversified Metals & Mining"},
    {"ticker": "NEU", "name": "NewMarket Corp", "sector": "Materials", "industry": "Specialty Chemicals"},
    {"ticker": "OLN", "name": "Olin Corp", "sector": "Materials", "industry": "Diversified Chemicals"},
    {"ticker": "RGLD", "name": "Royal Gold Inc", "sector": "Materials", "industry": "Gold"},
    {"ticker": "RPM", "name": "RPM International Inc", "sector": "Materials", "industry": "Specialty Chemicals"},
    {"ticker": "RS", "name": "Reliance Inc", "sector": "Materials", "industry": "Steel"},
    {"ticker": "SLGN", "name": "Silgan Holdings Inc", "sector": "Materials", "industry": "Metal, Glass & Plastic Containers"},
    {"ticker": "SMG", "name": "Scotts Miracle-Gro Co", "sector": "Materials", "industry": "Fertilizers & Agricultural Chemicals"},
    {"ticker": "SON", "name": "Sonoco Products Co", "sector": "Materials", "industry": "Paper & Plastic Packaging Products & Materials"},
    {"ticker": "WFG", "name": "West Fraser Timber Co Ltd", "sector": "Materials", "industry": "Paper & Plastic Packaging Products & Materials"},
    {"ticker": "WLK", "name": "Westlake Corp", "sector": "Materials", "industry": "Diversified Chemicals"},
    {"ticker": "WOR", "name": "Worthington Enterprises, Inc", "sector": "Materials", "industry": "Steel"},
    {"ticker": "WRK", "name": "WestRock Co", "sector": "Materials", "industry": "Paper & Plastic Packaging Products & Materials"},
    {"ticker": "X", "name": "United States Steel Corp", "sector": "Materials", "industry": "Steel"},
    # ──── Real Estate (S&P 400 MidCap) ────
    {"ticker": "ADC", "name": "Agree Realty Corp", "sector": "Real Estate", "industry": "Retail REITs"},
    {"ticker": "AHR", "name": "American Healthcare REIT Inc", "sector": "Real Estate", "industry": "Health Care REITs"},
    {"ticker": "AMH", "name": "American Homes 4 Rent", "sector": "Real Estate", "industry": "Single-Family Residential REITs"},
    {"ticker": "BRX", "name": "Brixmor Property Group Inc", "sector": "Real Estate", "industry": "Retail REITs"},
    {"ticker": "CDP", "name": "COPT Defense Properties", "sector": "Real Estate", "industry": "Office REITs"},
    {"ticker": "CTRE", "name": "CareTrust REIT Inc", "sector": "Real Estate", "industry": "Health Care REITs"},
    {"ticker": "CUBE", "name": "CubeSmart", "sector": "Real Estate", "industry": "Industrial REITs"},
    {"ticker": "CUZ", "name": "Cousins Properties Inc", "sector": "Real Estate", "industry": "Office REITs"},
    {"ticker": "EGP", "name": "Eastgroup Properties Inc", "sector": "Real Estate", "industry": "Industrial REITs"},
    {"ticker": "ELS", "name": "Equity LifeStyle Properties Inc", "sector": "Real Estate", "industry": "Single-Family Residential REITs"},
    {"ticker": "EPR", "name": "EPR Properties", "sector": "Real Estate", "industry": "Other Specialized REITs"},
    {"ticker": "FR", "name": "First Industrial Realty Trust Inc", "sector": "Real Estate", "industry": "Industrial REITs"},
    {"ticker": "GLPI", "name": "Gaming and Leisure Properties Inc", "sector": "Real Estate", "industry": "Other Specialized REITs"},
    {"ticker": "HR", "name": "Healthcare Realty Trust Inc", "sector": "Real Estate", "industry": "Health Care REITs"},
    {"ticker": "IRT", "name": "Independence Realty Trust, Inc", "sector": "Real Estate", "industry": "Multi-Family Residential REITs"},
    {"ticker": "JLL", "name": "Jones Lang LaSalle Inc", "sector": "Real Estate", "industry": "Real Estate Services"},
    {"ticker": "KRC", "name": "Kilroy Realty Corp", "sector": "Real Estate", "industry": "Office REITs"},
    {"ticker": "KRG", "name": "Kite Realty Group Trust", "sector": "Real Estate", "industry": "Retail REITs"},
    {"ticker": "LAMR", "name": "Lamar Advertising Co", "sector": "Real Estate", "industry": "Other Specialized REITs"},
    {"ticker": "NNN", "name": "NNN REIT Inc", "sector": "Real Estate", "industry": "Retail REITs"},
    {"ticker": "OHI", "name": "Omega Healthcare Investors, Inc", "sector": "Real Estate", "industry": "Health Care REITs"},
    {"ticker": "PK", "name": "Park Hotels & Resorts Inc", "sector": "Real Estate", "industry": "Hotel & Resort REITs"},
    {"ticker": "REXR", "name": "Rexford Industrial Realty Inc", "sector": "Real Estate", "industry": "Industrial REITs"},
    {"ticker": "RYN", "name": "Rayonier Inc", "sector": "Real Estate", "industry": "Timber REITs"},
    {"ticker": "SBRA", "name": "Sabra Health Care REIT Inc", "sector": "Real Estate", "industry": "Health Care REITs"},
    {"ticker": "STAG", "name": "STAG Industrial Inc", "sector": "Real Estate", "industry": "Industrial REITs"},
    {"ticker": "VNO", "name": "Vornado Realty Trust", "sector": "Real Estate", "industry": "Office REITs"},
    {"ticker": "Z", "name": "Zillow Group Inc", "sector": "Real Estate", "industry": "Real Estate Services"},
    # ──── Technology (S&P 400 MidCap) ────
    {"ticker": "AEIS", "name": "Advanced Energy Industries Inc", "sector": "Technology", "industry": "Semiconductor Materials & Equipment"},
    {"ticker": "ALGM", "name": "Allegro Microsystems Inc", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "AMKR", "name": "Amkor Technology Inc", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "APPF", "name": "Appfolio Inc", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "ARW", "name": "Arrow Electronics Inc", "sector": "Technology", "industry": "Technology Distributors"},
    {"ticker": "AVT", "name": "Avnet Inc", "sector": "Technology", "industry": "Technology Distributors"},
    {"ticker": "BDC", "name": "Belden Inc", "sector": "Technology", "industry": "Electronic Components"},
    {"ticker": "BILL", "name": "BILL Holdings Inc", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "BSY", "name": "Bentley Systems, Inc", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "CGNX", "name": "Cognex Corp", "sector": "Technology", "industry": "Electronic Equipment & Instruments"},
    {"ticker": "CRUS", "name": "Cirrus Logic Inc", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "CVLT", "name": "Commvault Systems Inc", "sector": "Technology", "industry": "Systems Software"},
    {"ticker": "CXT", "name": "Crane NXT Co", "sector": "Technology", "industry": "Electronic Equipment & Instruments"},
    {"ticker": "DBX", "name": "Dropbox Inc", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "DLB", "name": "Dolby Laboratories Inc", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "DOCN", "name": "DigitalOcean Holdings Inc", "sector": "Technology", "industry": "Internet Services & Infrastructure"},
    {"ticker": "DOCU", "name": "DocuSign Inc", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "DT", "name": "Dynatrace Inc", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "ENTG", "name": "Entegris Inc", "sector": "Technology", "industry": "Semiconductor Materials & Equipment"},
    {"ticker": "FN", "name": "Fabrinet", "sector": "Technology", "industry": "Electronic Manufacturing Services"},
    {"ticker": "GWRE", "name": "Guidewire Software Inc", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "IDCC", "name": "InterDigital Inc", "sector": "Technology", "industry": "Communications Equipment"},
    {"ticker": "IPGP", "name": "IPG Photonics Corp", "sector": "Technology", "industry": "Electronic Manufacturing Services"},
    {"ticker": "KD", "name": "Kyndryl Holdings Inc", "sector": "Technology", "industry": "IT Consulting & Other Services"},
    {"ticker": "LFUS", "name": "Littelfuse Inc", "sector": "Technology", "industry": "Electronic Components"},
    {"ticker": "LSCC", "name": "Lattice Semiconductor Corp", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "MANH", "name": "Manhattan Associates Inc", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "MKSI", "name": "MKS Incorporated", "sector": "Technology", "industry": "Semiconductor Materials & Equipment"},
    {"ticker": "MTSI", "name": "MACOM Technology Solutions Holdings Inc", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "NOVT", "name": "Novanta Inc", "sector": "Technology", "industry": "Electronic Equipment & Instruments"},
    {"ticker": "NTNX", "name": "Nutanix Inc", "sector": "Technology", "industry": "Systems Software"},
    {"ticker": "OKTA", "name": "Okta Inc", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "OLED", "name": "Universal Display Corp", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "ONTO", "name": "Onto Innovation Inc", "sector": "Technology", "industry": "Semiconductor Materials & Equipment"},
    {"ticker": "PATH", "name": "UiPath Inc", "sector": "Technology", "industry": "Systems Software"},
    {"ticker": "PEGA", "name": "Pegasystems Inc", "sector": "Technology", "industry": "Application Software"},
    {"ticker": "QLYS", "name": "Qualys Inc", "sector": "Technology", "industry": "Systems Software"},
    {"ticker": "RMBS", "name": "Rambus Inc", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "SANM", "name": "Sanmina Corp", "sector": "Technology", "industry": "Electronic Manufacturing Services"},
    {"ticker": "SITM", "name": "SiTime Corp", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "SLAB", "name": "Silicon Laboratories Inc", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "SMTC", "name": "Semtech Corp", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "SNX", "name": "TD Synnex Corp", "sector": "Technology", "industry": "Technology Distributors"},
    {"ticker": "SYNA", "name": "Synaptics Inc", "sector": "Technology", "industry": "Semiconductors"},
    {"ticker": "TTMI", "name": "TTM Technologies Inc", "sector": "Technology", "industry": "Electronic Manufacturing Services"},
    {"ticker": "TWLO", "name": "Twilio Inc", "sector": "Technology", "industry": "Systems Software"},
    {"ticker": "VIAV", "name": "Viavi Solutions Inc", "sector": "Technology", "industry": "Communications Equipment"},
    {"ticker": "VNT", "name": "Vontier Corp", "sector": "Technology", "industry": "Electronic Equipment & Instruments"},
    {"ticker": "WK", "name": "Workiva Inc", "sector": "Technology", "industry": "Application Software"},
    # ──── Utilities (S&P 400 MidCap) ────
    {"ticker": "BKH", "name": "Black Hills Corp", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "IDA", "name": "Idacorp Inc", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "NFG", "name": "National Fuel Gas Co", "sector": "Utilities", "industry": "Gas Utilities"},
    {"ticker": "NJR", "name": "New Jersey Resources Corp", "sector": "Utilities", "industry": "Gas Utilities"},
    {"ticker": "NWE", "name": "NorthWestern Energy Group Inc", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "OGE", "name": "OGE Energy Corp", "sector": "Utilities", "industry": "Multi-Utilities"},
    {"ticker": "OGS", "name": "ONE Gas Inc", "sector": "Utilities", "industry": "Gas Utilities"},
    {"ticker": "ORA", "name": "Ormat Technologies Inc", "sector": "Utilities", "industry": "Renewable Electricity"},
    {"ticker": "POR", "name": "Portland General Electric Co", "sector": "Utilities", "industry": "Electric Utilities"},
    {"ticker": "SR", "name": "Spire Inc", "sector": "Utilities", "industry": "Gas Utilities"},
    {"ticker": "SWX", "name": "Southwest Gas Holdings Inc", "sector": "Utilities", "industry": "Gas Utilities"},
    {"ticker": "UGI", "name": "UGI Corp", "sector": "Utilities", "industry": "Gas Utilities"},
]

_TTL        = 4 * 3600   # 4 hours — individual ticker cache
_WEEKLY_TTL = 7 * 86400  # 7 days — weekly picks cache (one set per week per user)
# Per-user in-flight lock for the on-demand generation path in weekly_picks()
# below — see its own 2026-09-23 comment for why this exists.
_weekly_picks_inflight: dict[str, asyncio.Lock] = {}

# asyncio.create_task() only holds a WEAK reference to the Task via the
# event loop's internal bookkeeping — per the stdlib docs, "the event loop
# only keeps a weak reference to the task... the task will disappear
# mid-execution" if nothing else references it. sector_roster()'s
# background scan (below) is the longest-lived fire-and-forget task in the
# app (up to a few minutes for the biggest sectors), so it's the task most
# likely to actually get garbage-collected before finishing — this set is
# a real strong reference, cleared via add_done_callback once each task
# completes (see sector_roster()).
_BACKGROUND_SCAN_TASKS: set[asyncio.Task] = set()


def _fetch_one(entry: dict) -> dict:
    ticker = entry["ticker"]
    cached = cache_get(f"screener:{ticker}")
    if cached:
        return cached
    try:
        q       = fh_quote(ticker)
        metrics = fh_metrics(ticker)

        price   = q["price"]     if q else None
        chg_pct = q["change_pct"] if q else None

        # market cap: Finnhub returns in millions — convert to units
        mkt_cap_m = metrics.get("marketCapitalization")
        mkt_cap   = mkt_cap_m * 1_000_000 if mkt_cap_m else None

        pe      = metrics.get("peBasicExclExtraTTM") or metrics.get("peNormalizedAnnual")
        fwd_pe  = metrics.get("peForwardTTM")
        # revenueGrowthTTMYoy is already in % (e.g. 15.3 = 15.3%), convert to ratio for score logic
        rev_gr_pct = metrics.get("revenueGrowthTTMYoy")
        rev_gr     = rev_gr_pct / 100.0 if rev_gr_pct is not None else None
        # netProfitMarginTTM is already in % (e.g. 21.5), convert to ratio for score logic
        margin_pct = metrics.get("netProfitMarginTTM")
        margin     = margin_pct / 100.0 if margin_pct is not None else None
        div_yield  = metrics.get("dividendYieldIndicatedAnnual")

        # Simple composite score 0-100
        score = 50
        if rev_gr   and rev_gr   > 0.20: score += 15
        elif rev_gr and rev_gr   > 0.10: score += 8
        if margin   and margin   > 0.20: score += 15
        elif margin and margin   > 0.10: score += 8
        if fwd_pe:
            if fwd_pe < 20:   score += 15
            elif fwd_pe < 30: score += 8
            elif fwd_pe > 50: score -= 10
        score = max(0, min(100, score))

        data = {
            "ticker":     ticker,
            "name":       entry["name"],
            "sector":     entry["sector"],
            "industry":   entry.get("industry", ""),
            "price":      round(price, 2)    if price     else None,
            "change_pct": chg_pct,
            "market_cap": mkt_cap,
            "pe":         round(pe, 1)       if pe        else None,
            "fwd_pe":     round(fwd_pe, 1)   if fwd_pe    else None,
            "rev_growth": round(rev_gr_pct, 1) if rev_gr_pct is not None else None,
            "margin":     round(margin_pct, 1) if margin_pct is not None else None,
            "div_yield":  round(div_yield, 2)  if div_yield  else None,
            "recom":      "",
            "score":      score,
        }
        cache_set(f"screener:{ticker}", data, ttl=_TTL)
        return data
    except Exception:
        return {**entry, "industry": entry.get("industry", ""), "price": None, "score": 0}


def _fetch_batch(entries: list[dict], max_workers: int = 20) -> list[dict]:
    """Was a plain sequential `[_fetch_one(e) for e in entries]` — fine for
    the 20-ticker /screen route, but deadly for the ~556-ticker UNIVERSE
    scan both `weekly_picks()`'s on-demand fallback and worker.py's Sunday
    `job_weekly_screener_generate` run: up to 2 sequential blocking Finnhub
    calls PER ticker on a cold cache meant minutes of wall-clock time before
    a single result came back (the "Screener Semanal se queda cargando"
    bug). Bounded thread-pool concurrency instead — 20 in flight at once
    (not unbounded, to stay under Finnhub's rate limit) cuts that to
    roughly 1/20th of the sequential wall-clock time. Callers already wrap
    this whole function in `asyncio.to_thread`, so running a thread pool
    inside it doesn't block the event loop any more than before."""
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        results = list(pool.map(_fetch_one, entries))
    return [r for r in results if r.get("price") is not None]


@router.post("")
async def screen(request: dict, user_id: str = Depends(get_current_user_id)):
    sector  = request.get("sector")   # None = all
    query   = request.get("query", "").strip()

    subset = [s for s in UNIVERSE if not sector or s["sector"] == sector]

    # Fetch up to 20 stocks (cached after first call)
    stocks = await asyncio.to_thread(_fetch_batch, subset[:20])
    stocks.sort(key=lambda x: x.get("score", 0), reverse=True)

    ai_insight = None
    if query and stocks:
        profile = await _get_user_profile_safe(user_id)
        ai_insight = await ai_service.screen_stocks(stocks, query, profile)

    return {"results": stocks[:15], "ai_insight": ai_insight}


@router.get("/undervalued")
async def undervalued(
    sector: str | None = None, limit: int = 60, lang: str | None = None,
    browse: bool = False, user_id: str = Depends(get_current_user_id),
):
    """Real, DCF-backed undervalued candidates — cache-only read (see
    undervalued_screener_service), refreshed weekly by a background job.
    Distinct from screen()/weekly_picks() above, which layer an LLM
    narrative over live Finnhub metrics, not the real DCF engine.

    `browse=true` (used by the Oportunidades list screen) removes the
    per-sector cap so every real candidate across the whole S&P 500-sized
    universe is returned, not just the ~5/sector "featured" ones — see
    get_undervalued's `per_sector_cap` docstring for what that trades off
    (non-featured candidates lack the AI blurb / relative-historical
    valuation). Existing callers (default `browse=false`) keep the exact
    prior behavior.

    `lang` is passed explicitly by the frontend (its live i18n.language) —
    preferred over reading profile.preferred_language, since the checklist
    item NAMES are translated client-side purely off i18n.language, and a
    stale/unsynced profile field would otherwise generate AI text in a
    different language than what the item names show (a real bug: profile
    sync to the backend can lag or fail silently, and there's no way for
    the user to notice a desync between "what I see" and "what the profile
    says"). Falls back to the profile field only if the frontend didn't
    send one (e.g. an older client build)."""
    from app.api.routes.chat import _is_premium
    profile = await _get_user_profile_safe(user_id)
    if lang not in ("es", "en"):
        lang = getattr(profile, "preferred_language", None) or "es"
    from app.services.undervalued_screener_service import get_undervalued, bootstrap_fill_if_empty_sync

    if not _is_premium(profile):
        # 100% Premium (Diego's Aug 16 Free/Premium spec, §5) — no limited
        # free version, no tickers/content leaked. Free gets a REAL count
        # of how many candidates exist this week (never hardcoded, never
        # fabricated), sourced from the same cache-only read Premium uses
        # (per_sector_cap=None = full real universe, same as browse=true)
        # — zero extra AI/API cost.
        try:
            full = get_undervalued(limit=10_000, sector=sector, lang=lang, per_sector_cap=None)
            if not full["results"]:
                await asyncio.to_thread(bootstrap_fill_if_empty_sync)
                full = get_undervalued(limit=10_000, sector=sector, lang=lang, per_sector_cap=None)
        except Exception as exc:
            logger.error("undervalued(): teaser count failed: %s", exc, exc_info=True)
            full = {"results": []}
        return {"is_premium": False, "teaser_count": len(full["results"])}

    try:
        result = get_undervalued(limit=limit, sector=sector, lang=lang, **({"per_sector_cap": None} if browse else {}))
        if not result["results"]:
            # Cache is completely empty (worker hasn't run its startup/weekly
            # refresh yet) — never return a blank screen. Slower this one time
            # (small subset scan), fast for every request after.
            await asyncio.to_thread(bootstrap_fill_if_empty_sync)
            result = get_undervalued(limit=limit, sector=sector, lang=lang, **({"per_sector_cap": None} if browse else {}))
    except Exception as exc:
        # This list must never fail visibly — worst case, show an empty
        # (but honest) list rather than a raw 500.
        logger.error("undervalued(): get_undervalued/bootstrap failed: %s", exc, exc_info=True)
        result = {"results": [], "generated_at": 0}
    return {"is_premium": True, **result}


@router.get("/weekly-opportunities")
async def weekly_opportunities(lang: str | None = None, user_id: str = Depends(get_current_user_id)):
    """Diego, 2026-09-24: "ese es el que quiero que sea el Screener Semanal,
    el único" — the real, DCF-backed, per-user-personalized picks (same
    engine and same 5 tickers as worker.py's job_weekly_opportunities_push,
    "Nuvos Radar detectó N posibles subvaloradas"), not the AI-narrative
    weekly_picks() above. This is the read side of that exact push: never
    recomputes a fresh random pick on every page load (which would both
    show something different from what was actually pushed AND burn new
    candidates out of the user's future "never repeat" pool) — reads back
    the SAME tickers that were actually sent, from weekly_opportunities_
    history's real sent_at record.

    Returns whatever was sent on the user's most recent send-day (could be
    fewer than 5 — never fabricated, see pick_weekly_opportunities_for_
    user's own docstring), or computes+records one now (the rare on-demand
    fallback) for a Premium user who has never had this job run for them
    yet (new signup, or missed a run).

    Diego, 2026-09-24: "Cómo noooooo???? Si el domingo me diste una lista
    de 5 posiciones" — this used to re-join the sent tickers against the
    CURRENT live undervalued-screener cache (get_undervalued), which only
    holds tickers passing the margin-of-safety gate RIGHT NOW. A completely
    real pick from Sunday can silently drop out of that live list days
    later (its price moved, or the cache simply refreshed since) — showing
    an empty screen for data that was genuinely sent. Now reads the real
    `snapshot` persisted at send time (migration 107) instead, so what's
    shown is permanently independent of what happens to the live universe
    afterward. Falls back to the live-cache join only for pre-migration
    rows that have no snapshot yet."""
    from app.api.routes.chat import _is_premium
    from app.services.undervalued_screener_service import get_undervalued, pick_weekly_opportunities_for_user, bootstrap_fill_if_empty_sync
    profile = await _get_user_profile_safe(user_id)
    if lang not in ("es", "en"):
        lang = getattr(profile, "preferred_language", None) or "es"

    if not _is_premium(profile):
        return {"is_premium": False}

    db = get_supabase()
    hist = await run_query(
        db.table("weekly_opportunities_history").select("ticker, sent_at, snapshot").eq("user_id", user_id).order("sent_at", desc=True)
    )
    rows = hist.data or []

    # Diego, 2026-09-27: "SIEMPRE debe mostrar las 5 opciones de la semana
    # para cada usuario" — and the list stays the same all week. A "week"
    # is anchored to the Sunday 12:10 ET job run (job_weekly_opportunities_
    # push), not to a calendar date: the old "same date as the newest row"
    # grouping (a) kept showing LAST week's batch forever to anyone the
    # job skipped (new Premium mid-week, a failed run), and (b) stuck at
    # fewer than 5 when the pool came up short. Now: this week's batch if
    # it exists, topped up to 5 with real candidates when short, or picked
    # on the spot (and recorded, so it never changes again this week).
    week_start = _weekly_opportunities_week_start()
    now = datetime.now(timezone.utc)
    this_week = [r for r in rows if _parse_ts(r.get("sent_at")) >= week_start]
    if not this_week and rows and now < week_start + timedelta(hours=_WEEKLY_JOB_GRACE_HOURS):
        # The Sunday job is (probably) still working through users — keep
        # showing last week's real list until it reaches this user, rather
        # than racing it with a second batch.
        prev_start = week_start - timedelta(days=7)
        this_week = [r for r in rows if _parse_ts(r.get("sent_at")) >= prev_start] or rows[:5]
    else:
        missing_count = 5 - len(this_week)
        if missing_count > 0:
            this_week = this_week + await _top_up_weekly_opportunities(
                db, user_id, getattr(profile, "risk_tolerance", None), rows, this_week, missing_count
            )

    results = [r["snapshot"] for r in this_week if r.get("snapshot")]
    missing = [r["ticker"] for r in this_week if not r.get("snapshot")]
    if missing:
        # Pre-migration-107 rows with no snapshot — fall back to the old
        # live-cache join for those specific tickers only, same honest
        # "drop it, never fabricate" behavior as before if it's no longer
        # in the live universe either.
        try:
            full = get_undervalued(limit=10_000, sector=None, lang=lang, per_sector_cap=None)
            if not full["results"]:
                await asyncio.to_thread(bootstrap_fill_if_empty_sync)
                full = get_undervalued(limit=10_000, sector=None, lang=lang, per_sector_cap=None)
        except Exception as exc:
            logger.error("weekly_opportunities: get_undervalued fallback failed: %s", exc, exc_info=True)
            full = {"results": []}
        by_ticker = {r["ticker"]: r for r in full["results"]}
        results.extend(by_ticker[t] for t in missing if t in by_ticker)

    generated_at = max((r.get("sent_at") or "" for r in this_week), default="") or None
    return {"is_premium": True, "results": results[:5], "generated_at": generated_at}


# The Sunday job (worker.py job_weekly_opportunities_push) runs at 12:10 ET;
# give it this long to reach every user before the endpoint picks on its own.
_WEEKLY_JOB_GRACE_HOURS = 3


def _weekly_opportunities_week_start() -> datetime:
    """Most recent Sunday 12:10 ET (the weekly job's run time), as UTC."""
    from zoneinfo import ZoneInfo
    et = ZoneInfo("America/New_York")
    now_et = datetime.now(et)
    days_since_sunday = (now_et.weekday() + 1) % 7
    start = (now_et - timedelta(days=days_since_sunday)).replace(hour=12, minute=10, second=0, microsecond=0)
    if start > now_et:
        start -= timedelta(days=7)
    return start.astimezone(timezone.utc)


def _parse_ts(value) -> datetime:
    try:
        ts = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)
    except Exception:
        return datetime.min.replace(tzinfo=timezone.utc)


def _weekly_snapshot(p: dict) -> dict:
    return {
        "ticker": p.get("ticker"), "company_name": p.get("company_name"),
        "sector": p.get("sector"), "price": p.get("price"),
        "intrinsic_value_base": p.get("intrinsic_value_base"),
        "intrinsic_value_conservative": p.get("intrinsic_value_conservative"),
        "intrinsic_value_optimistic": p.get("intrinsic_value_optimistic"),
        "margin_of_safety_pct": p.get("margin_of_safety_pct"),
        "thesis_scores": p.get("thesis_scores"),
    }


async def _top_up_weekly_opportunities(
    db, user_id: str, risk_tolerance, all_rows: list[dict], this_week: list[dict], count: int,
) -> list[dict]:
    """`count` more REAL picks for this week (same picker as the Sunday
    job), recorded with sent_at=now so they stay put for the rest of the
    week. Prefers never-sent tickers; only if the real universe has run
    out of those does it allow a ticker sent in an earlier week (never one
    already in this week's list). Returns history-shaped rows."""
    from app.services.undervalued_screener_service import pick_weekly_opportunities_for_user, bootstrap_fill_if_empty_sync

    this_week_tickers = {r["ticker"] for r in this_week}
    ever_sent = {r["ticker"] for r in all_rows}
    picks = await asyncio.to_thread(pick_weekly_opportunities_for_user, risk_tolerance, ever_sent, count)
    if len(picks) < count:
        more = await asyncio.to_thread(
            pick_weekly_opportunities_for_user, risk_tolerance, this_week_tickers | {p["ticker"] for p in picks}, count - len(picks)
        )
        picks += more
    if not picks and not this_week:
        # Cold screener cache (e.g. right after a deploy) — build it once, then pick.
        await asyncio.to_thread(bootstrap_fill_if_empty_sync)
        picks = await asyncio.to_thread(pick_weekly_opportunities_for_user, risk_tolerance, ever_sent, count)
    if not picks:
        logger.warning("weekly_opportunities: could not top up %s (%d missing) — universe empty", user_id, count)
        return []

    now_iso = datetime.now(timezone.utc).isoformat()
    new_rows = [{"user_id": user_id, "ticker": p["ticker"], "sent_at": now_iso, "snapshot": _weekly_snapshot(p)} for p in picks]
    try:
        await run_query(db.table("weekly_opportunities_history").upsert(new_rows, on_conflict="user_id,ticker"))
    except Exception as exc:
        # Still show them now; they'll be re-picked (same ranking) next open.
        logger.warning("weekly_opportunities: failed to record top-up for %s: %s", user_id, exc)
    return [{"ticker": r["ticker"], "sent_at": now_iso, "snapshot": r["snapshot"]} for r in new_rows]


@router.get("/sector-roster")
async def sector_roster(sector: str, user_id: str = Depends(get_current_user_id)):
    """Every real company in one GICS sector for the Oportunidades sector-
    browse list — ticker, name, price, base fair value, NO margin-of-
    safety filter (Diego, 2026-09-07: "no solo las de margen de seguridad
    positivo, me refiero a todas las empresas del sector"). Deliberately a
    separate endpoint from /undervalued: that one (and everything reading
    get_undervalued — the free-tier teaser count, the featured/AI-enriched
    carousel, chat's context block) must keep meaning "genuine positive-
    MOS opportunities only." This one is a full directory instead — same
    Premium wall as /undervalued's real sector browse, since the base
    fair value shown is still the product's core paid content even for a
    company that isn't currently cheap.

    Cache-first (see undervalued_screener_service.get_or_build_sector_
    roster): if the weekly/admin-triggered full-universe refresh already
    populated this sector, this is a fast cache read like any other
    screener endpoint. Diego, 2026-09-08: that full-universe refresh
    proved unreliable under Railway's own constraints (stuck builds, a
    502 on the trigger, a failed worker restart — all Railway-side, not
    this app's code) — so on a cache MISS this now live-scans just this
    ONE sector's ~30-170 tickers on the spot (same on-demand pattern as
    the Earnings screen's per-ticker fetch, not a 930-ticker batch), and
    merges the result into the shared cache so it's instant for every
    later visitor. Slow (up to a few minutes) only the first time any
    given sector is opened after a cold cache; every visit after that —
    by anyone — is fast.

    Every row's `price` is overlaid with a real ≤60s-old live quote
    (_with_live_prices_bulk) regardless of how stale the cached roster
    entry's own price is — Diego, 2026-09-08: "todas las empresas deben
    tener sus precios actuales en tiempo real". `intrinsic_value_base`
    is NOT overlaid — same "DCF/AI narrative can sit in cache, price
    never does" split as every other screener card."""
    from app.api.routes.chat import _is_premium
    profile = await _get_user_profile_safe(user_id)
    if not _is_premium(profile):
        raise HTTPException(status_code=403, detail={
            "code": "premium_required",
            "message": "La lista completa por sector es exclusiva para Premium.",
        })
    from app.services.undervalued_screener_service import get_sector_roster, get_or_build_sector_roster
    try:
        cached = await asyncio.to_thread(get_sector_roster, sector)
        if cached["results"]:
            cached["results"] = await asyncio.to_thread(_with_live_prices_bulk, cached["results"])
            return cached

        # Diego, 2026-09-09: "las 927 empresas tienen que estar ahí sí o
        # sí" — a cold sector's live scan (get_or_build_sector_roster) is
        # real, bounded work (10-worker pool, ~30-170 tickers), but for the
        # 5 biggest sectors (Industrials 169, Financials 140, Technology
        # 134, Consumer Discretionary 101, Healthcare 98 — together most of
        # the 927-ticker universe) that comfortably exceeds Railway's own
        # edge-proxy timeout (confirmed live: ~51s before a 502, well under
        # this scan's realistic worst case) — the request died at the edge
        # before ever getting a real answer, no matter how generous the
        # client-side timeout was set. Dispatched as a real background task
        # instead: returns immediately with `building: true`, the frontend
        # polls this same endpoint again a few seconds later and gets the
        # real, complete result once the scan (still running server-side,
        # unaffected by the client/edge connection dropping) finishes and
        # merges into the shared cache — every later visitor to this sector
        # then hits the fast cache-read path above, exactly as designed.
        # The lock stops 50 people opening the same cold sector at once
        # from launching 50 redundant full scans.
        lock_key = f"sectorroster_scan_lock:{sector.lower()}"
        token = acquire_lock(lock_key, ttl=180)
        if token is not None:
            async def _scan_and_release():
                try:
                    await asyncio.to_thread(get_or_build_sector_roster, sector)
                except Exception as exc:
                    logger.error("sector_roster(): background scan failed for %s: %s", sector, exc, exc_info=True)
                finally:
                    release_lock(lock_key, token)
            # Bug fix (2026-09-09): the task from create_task() was never
            # stored anywhere, so it only had asyncio's WEAK reference —
            # real production symptom: Industrials/Communication Services/
            # Consumer Staples (the biggest, slowest-to-scan sectors, so
            # the task lived longest) intermittently never finished, the
            # lock and the "no results yet" state just stuck. Storing it
            # in a real module-level set keeps it alive until it's done.
            task = asyncio.create_task(_scan_and_release())
            _BACKGROUND_SCAN_TASKS.add(task)
            task.add_done_callback(_BACKGROUND_SCAN_TASKS.discard)
        return {"results": [], "generated_at": 0, "building": True}
    except Exception as exc:
        logger.error("sector_roster(): failed: %s", exc, exc_info=True)
        return {"results": [], "generated_at": 0}


@router.get("/valuation-backtest")
async def valuation_backtest(user_id: str = Depends(get_current_user_id)):
    """"What $10,000 became" panel — a real 5-year equal-weighted-basket
    comparison (TODAY's real Nuvos classification applied to real monthly
    prices, see valuation_backtest_service.py's module docstring for why
    this is NOT a genuine point-in-time signal backtest and must be labeled
    as such in the UI). Cache-only read, refreshed weekly alongside the
    undervalued screener; returns {} (never a fabricated placeholder) if
    the worker hasn't populated it yet — the frontend hides the panel in
    that case rather than showing a stale/fake chart."""
    from app.services.valuation_backtest_service import get_valuation_backtest
    try:
        result = get_valuation_backtest()
    except Exception as exc:
        logger.error("valuation_backtest(): get_valuation_backtest failed: %s", exc, exc_info=True)
        result = None
    return result or {}


def _latest_reported_earnings_period(ticker: str) -> str | None:
    """Most recent fiscal period (e.g. '2026-06-30') this ticker has actually
    reported earnings for, per Finnhub /stock/earnings. Used as the
    invalidation signal for the quick-analysis cache: the DCF+AI analysis is
    kept for up to _QUICK_ANALYSIS_CACHE_TTL (3 months), but gets recomputed
    the moment this value changes — i.e. right after the company's next
    earnings report — rather than on a dumb calendar timer. Cached 12h since
    this is just a cheap metadata check, not the analysis itself; returns
    None (never invented) on any failure, in which case the caller falls
    back to serving the existing cache untouched."""
    ck = f"fh:latest_earnings_period:{ticker}"
    cached = cache_get(ck)
    if cached is not None:
        return cached or None
    try:
        import os
        import requests as _req
        key = os.getenv("FINNHUB_API_KEY", "")
        if not key:
            return None
        r = _req.get(
            "https://finnhub.io/api/v1/stock/earnings",
            params={"symbol": ticker, "token": key},
            timeout=8,
        )
        items = r.json() if r.status_code == 200 else None
        if not items or not isinstance(items, list):
            cache_set(ck, "", ttl=3600 * 12)
            return None
        # 2026-11-25 (NVDA incident): Finnhub's /stock/earnings response
        # mixes already-reported quarters with upcoming SCHEDULED/estimated
        # ones in the same list — a forward period has a real "period" date
        # but `epsActual` is None (not yet reported). The old `max(periods)`
        # over every item, with no filter at all, could pick a future,
        # never-reported period as if it were "the latest reported earnings"
        # — confirmed live for NVDA, where Finnhub returned 4 entries, ALL
        # with epsActual=None (including one ~5 weeks in the future),
        # so this function returned a date nobody has actually reported yet.
        # `is not None` (never truthiness) because a real EPS of exactly
        # 0 must count as reported, not be treated as "missing". `period` is
        # parsed with `date.fromisoformat` (strict, real-calendar-date
        # validation) rather than compared as a raw string — a malformed or
        # non-string value from the provider is skipped, never raises and
        # never takes down the whole response's worth of otherwise-valid
        # periods with it.
        today = datetime.now(timezone.utc).date()

        def _valid_reported_period(item) -> str | None:
            if not isinstance(item, dict):
                return None
            period = item.get("period")
            if not isinstance(period, str):
                return None
            try:
                parsed = date.fromisoformat(period)
            except (ValueError, TypeError):
                return None
            # Python 3.11+'s `date.fromisoformat` also accepts non-canonical
            # ISO 8601 variants (basic "20260930", week dates like
            # "2026-W40-3") — round-tripping through `.isoformat()` and
            # requiring an exact match rejects anything that isn't plain
            # "YYYY-MM-DD", the only shape this provider's own field is
            # documented/expected to send.
            if parsed.isoformat() != period:
                return None
            # 2026-12-03: confirmed live that Finnhub's /stock/earnings
            # response for this same endpoint+params now reports the actual
            # EPS under `actual`, not `epsActual` (the field this gate
            # originally checked) — `epsActual` is kept as a fallback in
            # case a given account/response still uses the older name, but
            # checking only `epsActual` made this gate always reject every
            # item, permanently blocking financialTrends backfills for any
            # ticker that depends on it (found via AXP/DOW/EQIX/PGR/RCL/
            # RTX/SCHW/SO all stuck on skipped_no_reported_period).
            if item.get("actual") is None and item.get("epsActual") is None:
                return None
            if parsed > today:
                return None
            return period

        periods = [p for p in (_valid_reported_period(i) for i in items) if p]
        latest = max(periods) if periods else None
        cache_set(ck, latest or "", ttl=3600 * 12)
        return latest
    except Exception:
        return None


def _apply_live_quote(result: dict, quote: dict | None) -> dict:
    """Overlays an ALREADY-FETCHED live quote onto an otherwise long-cached
    quick-analysis payload — the DCF/AI narrative can safely sit in cache
    for months, but the price and day-change shown next to it should always
    track the market. Falls back to whatever price the cached payload
    already has if the live quote is unavailable. Split out from
    _with_live_price so the quote fetch itself can be fired concurrently
    with other work (see _quick_analysis_result) instead of blocking on it
    inline."""
    if not quote or not quote.get("price"):
        return result
    result = dict(result)
    result["price"] = quote["price"]
    result["change_pct"] = quote.get("change_pct", result.get("change_pct"))
    return result


def _with_live_price(result: dict, ticker: str) -> dict:
    """Fetch-then-overlay convenience wrapper around _apply_live_quote, for
    callers that don't already need the quote fetch to run concurrently
    with something else (see _quick_analysis_result for the concurrent
    version)."""
    return _apply_live_quote(result, fh_quote(ticker))


def _with_live_prices_bulk(results: list[dict]) -> list[dict]:
    """_with_live_price's counterpart for a whole LIST of tickers at once —
    the Oportunidades sector-browse list (Diego, 2026-09-08: "todas las
    empresas deben tener sus precios actuales en tiempo real"). The
    roster's own `price` field is only as fresh as whenever that sector
    was last scanned (up to the 8-day cache TTL, or fresh-just-now on a
    cold-sector live fill) — this overlays a real ≤60s-old quote per
    ticker on top, same discipline as every other screener card, just
    fanned out over a bounded thread pool (same _SCAN_MAX_WORKERS-style
    concurrency as the roster scan itself) instead of one ticker at a
    time, so a 100+-company sector doesn't serialize into a slow
    request. A ticker whose live quote fails/is unavailable just keeps
    its last-known roster price — never blocks or drops the row."""
    import concurrent.futures

    def _quote_one(entry: dict):
        try:
            return entry["ticker"], fh_quote(entry["ticker"])
        except Exception:
            return entry["ticker"], None

    quotes: dict[str, dict | None] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as executor:
        for ticker, quote in executor.map(_quote_one, results):
            quotes[ticker] = quote

    return [_apply_live_quote(r, quotes.get(r["ticker"])) for r in results]


def _is_presentable_diagnostic_snapshot(snapshot: dict | None) -> bool:
    """BA incident, 2026-11-30 (P0 availability audit): `diagnostic_
    snapshot` can be written by TWO different paths that don't produce the
    same shape — a real live build (ticker/companyName/score/valuation/...,
    the full `CompanyDiagnosticData` contract) vs
    `persist_financial_trends_only` (company_valuation_service.py,
    2026-11-24 PCG-incident fix), which deliberately writes ONLY
    `{"financialTrends": {...}}` to avoid falsely claiming full-shape
    compliance it never verified. BA's persisted row has exactly that
    shape (validation_status=insufficient_data, snapshot_schema_version=
    None) — every `old_snapshot`-serving shortcut below used to treat
    ANY truthy snapshot as safe to hand to `_apply_live_quote_diagnostic`
    and return directly, with no `dataAvailability` set, so
    isFullDiagnostic() on the frontend (which only checks
    `!dataAvailability`) wrongly read this as a complete diagnostic —
    EntenderNegocioPreview/ResumenPreview/etc. then crash on `const {...}
    = data.valuation` since `valuation` was never actually present. A
    snapshot missing the base full-diagnostic fields must never be served
    through these shortcuts; `old_snapshot` is treated as absent instead,
    so every caller falls through to its own already-correct handling
    (a real rebuild, or `_degraded_diagnostic`'s honest dataAvailability
    branches)."""
    if not snapshot:
        return False
    # 2026-12-09 Fase 2 (Opción A, selective-recovery audit): widened from
    # "not exactly {financialTrends}" to an explicit presence check on
    # `valuation` — the ONE field whose absence is the actual, named
    # failure mode this function exists to prevent (see this function's
    # own docstring: "crash on `const {...} = data.valuation`"). The old
    # exact-key-set check only ever recognized ONE specific partial shape
    # (persist_financial_trends_only's `{"financialTrends": {...}}`) as
    # non-presentable; `rebuild_diagnostic_snapshot_fields_only`'s own
    # partial shape (financialTrends + revenueBreakdown + financialHealth
    # + roicAdjustedForBuybacks, deliberately never `valuation` — see
    # SELECTIVE_RECOVERY_SAFE_FIELDS, company_valuation_service.py) is a
    # SECOND, different partial shape that the old check would have
    # wrongly let straight through as "presentable", reproducing the exact
    # BA-incident crash this function was built to stop. Checking for the
    # one field every REAL full build always includes (build_company_
    # diagnostic only ever returns non-None when it has a real valuation
    # to report) is correct for any current or future partial shape, not
    # just the ones already known about today.
    return "valuation" in snapshot


def _apply_live_quote_diagnostic(cached: dict, quote: dict | None, lang: str = "es") -> dict:
    """`_apply_live_quote`'s equivalent for `/company-diagnostic`'s nested
    `CompanyDiagnosticData` shape (methodology audit round 3, see /Users/
    diegoarria/.claude/plans/cosmic-munching-crown.md) — this endpoint's
    cache-hit path previously returned the cached payload completely as-is,
    with NO live-price overlay at all (unlike quick_analysis), so
    `valuation.currentPrice`/`peCurrent`/`peNormalized`/`marginOfSafetyPercent`
    could silently be stale for up to 90 days on repeat views of the same
    ticker. `baseFairValue`/`conservative`/`optimistic` (the DCF scenario
    values themselves) are NOT price-dependent and stay untouched, same
    philosophy as `_apply_live_quote`. Falls back to the cached values
    unchanged if the live quote is unavailable — never fabricates one.
    Takes an ALREADY-FETCHED quote — see _with_live_price_diagnostic for a
    fetch-then-overlay wrapper, and _company_diagnostic_result for why the
    fetch is fired concurrently instead.

    Diego, 2026-09-07: `scoreLabel` ("Cara"/"Precio Justo"/"+ Descuento"),
    `pillarScores.value` and the "Descuento Significativo" badge are all
    ALSO derived from margin-of-safety at build time (see
    company_diagnostic_service._score_label/_pillar_scores/_badges) — a
    stale-price cache hit used to leave those exactly as they were at the
    old price while only marginOfSafetyPercent itself got refreshed above,
    so a big enough price move could show e.g. a "Cara" scoreLabel right
    above a freshly-recomputed "infravalorada en un 26%" verdict on the
    same card. Recomputed here from the SAME fresh mos so every mos-derived
    field the response carries stays internally consistent."""
    from app.services.company_diagnostic_service import (
        _score_label, _BADGE_CATALOG_ES, _BADGE_CATALOG_EN,
    )
    from app.services.valuation.numeric_helpers import calc_margin_of_safety

    if not quote or not quote.get("price"):
        return cached
    price = quote["price"]
    cached = dict(cached)
    valuation = dict(cached.get("valuation") or {})
    if not valuation:
        return cached

    valuation["currentPrice"] = price
    # 2026-12-09 (Diego: "quiero que los precios... muestren su movimiento
    # constante del día") — same live `quote` already fetched for `price`
    # above; `.get()` so a quote shape without these (a stale cache/older
    # provider response) degrades to None rather than raising.
    valuation["currentPriceChange"] = quote.get("change")
    valuation["currentPriceChangePercent"] = quote.get("change_pct")
    base_fv = valuation.get("baseFairValue")
    mos = None
    if base_fv is not None:
        mos = calc_margin_of_safety(base_fv, price)
        valuation["marginOfSafetyPercent"] = mos

    eps_gaap = valuation.get("_epsGaap")
    if eps_gaap and eps_gaap > 0:
        valuation["peCurrent"] = round(price / eps_gaap, 1)
    eps_normalized = valuation.get("_epsNormalized")
    if eps_normalized and eps_normalized > 0:
        valuation["peNormalized"] = round(price / eps_normalized, 1)

    cached["valuation"] = valuation

    pillar_scores = dict(cached.get("pillarScores") or {})
    if mos is not None and pillar_scores.get("value") is not None:
        pillar_scores["value"] = round(min(100, max(0, 50 + mos)))
        cached["pillarScores"] = pillar_scores
        overall_score = round(sum(pillar_scores.values()) / len(pillar_scores))
        cached["score"] = overall_score
        cached["scoreLabel"] = _score_label(overall_score, mos, lang)

        discount_label = (_BADGE_CATALOG_EN if lang == "en" else _BADGE_CATALOG_ES)["discount"]
        badges = list(cached.get("badges") or [])
        has_discount = discount_label in badges
        if mos >= 25 and not has_discount and len(badges) < 3:
            badges.append(discount_label)
            cached["badges"] = badges
        elif mos < 25 and has_discount:
            cached["badges"] = [b for b in badges if b != discount_label]

    return cached


# 2026-11-24 hardening pass — fields inside `diagnostic["valuation"]` that
# describe/derive from THIS SPECIFIC row's bear/base/bull (methodology,
# scenario math, charts) — must never be left behind mismatched once
# baseFairValue/conservative/optimistic have been overlaid from a
# DIFFERENT row. Sourced from the persisted row's own `diagnostic_
# snapshot.valuation` (migration 117 — the full rendered diagnostic THAT
# row's own live build produced) when available, since that is the only
# place these breakdowns exist for an arbitrary persisted row; blanked to
# None otherwise rather than left showing a mismatched old breakdown.
# Deliberately excludes peCurrent/peForward/peHistoricalAvg/evFcf/
# analystTarget/currentPrice — independent of which valuation row is
# current (live price/EPS or third-party Wall Street consensus, not
# derived from our own intrinsic value).
_VALUATION_DEPENDENT_SUBFIELDS = (
    "scenarioBreakdown", "fairValueChart", "fairPeBreakdown", "waccDetails",
    "fcfAssumptions", "dualTrack", "classification", "upsidePotentialPercent",
    "validationStatus", "reviewReason",
)


def _apply_authoritative_valuation_diagnostic(cached: dict, persisted: dict | None, lang: str = "es") -> dict:
    """2026-11-24 P0 — Redis/Supabase divergence incident (AAPL: Redis
    served $264.60/$197.78/$296.52 for weeks while Supabase's current row
    held $271.50/$103.49/$334.45; root cause was `_attempt_build`
    committing `cache_set` BEFORE its own Supabase write-through was even
    attempted, combined with a timestamp-only reconciliation check that
    trusted any entry missing `_valuation_computed_at` forever). Supabase
    is now the ONLY source of truth for `baseFairValue`/`conservative`/
    `optimistic` and every field in `_VALUATION_DEPENDENT_SUBFIELDS` above
    — this function is the single place that enforces it, called on every
    `company_diagnostic:v10:*` cache hit AND right after a fresh persist,
    so there is exactly one overlay path, not two slightly different ones
    to keep in sync. Sets `valuationVerified=True` on success — the
    hardening pass's explicit, checkable counterpart to
    `_blank_unverified_valuation_diagnostic`'s `False`.

    Identity-based, NOT timestamp-based (Diego: "no utilices únicamente
    timestamps para garantizar identidad") — `cached`'s own
    `_source_valuation_id` must equal `persisted["id"]` (the REAL current
    row's id) or this overlay fires regardless of any wall-clock stamp.
    An entry with no `_source_valuation_id` at all (every entry cached
    before this fix, including AAPL's 4 stale keys) always mismatches and
    always gets reconciled — no grandfathered "trust it, it's probably
    fine" case like the old `_valuation_computed_at` check had.

    Recomputes every mos-derived field (score/pillarScores/scoreLabel/
    badges) from the overlaid baseFairValue — same discipline as
    `_apply_live_quote_diagnostic` above, so the response can never pair
    a freshly-corrected valuation with derived fields computed from the
    stale one (Diego's requirement 5). Never fabricates a valuation:
    no-ops if `persisted` is None/has no id, or itself has no numeric
    `base_fair_value` (e.g. a 'failed' row) — the caller decides what to
    show when there's genuinely nothing authoritative on file."""
    if not persisted or not persisted.get("id"):
        return cached
    persisted_id = persisted["id"]
    if cached.get("_source_valuation_id") == persisted_id:
        return cached  # already authoritative — nothing to reconcile

    # `company_valuations` has no `base_fair_value`/`conservative`/
    # `optimistic` columns (confirmed against migrations 114/115/116/117 —
    # no such ALTER TABLE exists). The base scenario is `intrinsic_value_
    # usd`; bear/bull live nested inside the `assumptions` JSONB column
    # (see scenarios_from_fetched_data's own return shape) — NOT as
    # top-level fields. Reading the wrong key names here would silently
    # no-op this entire overlay on every real row.
    base_fv = persisted.get("intrinsic_value_usd")
    if base_fv is None:
        return cached  # nothing numeric to overlay — leave the cached shape as-is
    assumptions = persisted.get("assumptions") or {}

    from app.services.company_diagnostic_service import _score_label, _BADGE_CATALOG_ES, _BADGE_CATALOG_EN
    from app.services.valuation.numeric_helpers import calc_margin_of_safety

    cached = dict(cached)
    valuation = dict(cached.get("valuation") or {})
    valuation["baseFairValue"] = base_fv
    valuation["conservative"] = assumptions.get("bear")
    valuation["optimistic"] = assumptions.get("bull")

    # Full-coherence overlay: scenarioBreakdown/fairValueChart/etc. must
    # describe THIS same row, never a mismatched old one. The persisted
    # row's own `diagnostic_snapshot` is the full rendered diagnostic ITS
    # OWN live build produced — when present, its `valuation` sub-dict is
    # the only authoritative source for these; absent it, there is nothing
    # trustworthy to show, so they're blanked rather than left stale.
    snapshot_valuation = ((persisted.get("diagnostic_snapshot") or {}).get("valuation") or {})
    for field in _VALUATION_DEPENDENT_SUBFIELDS:
        valuation[field] = snapshot_valuation.get(field)

    price = valuation.get("currentPrice")
    mos = calc_margin_of_safety(base_fv, price) if price is not None else None
    if mos is not None:
        valuation["marginOfSafetyPercent"] = mos
    cached["valuation"] = valuation
    cached["_source_valuation_id"] = persisted_id
    cached["valuationAsOf"] = persisted.get("computed_at")
    cached["valuationVerified"] = True
    cached["valuationUnavailableReason"] = None

    # 2026-11-24 hardening: previously gated on `pillar_scores.get("value")
    # is not None`, so a cached shape with no pre-existing "value" pillar
    # at all silently kept score/scoreLabel/badges stale even though
    # baseFairValue itself had just been corrected. Only requires the
    # pillarScores dict to exist at all — the "value" key is now always
    # (re)written below, not merely updated if it already happened to be there.
    pillar_scores = dict(cached.get("pillarScores") or {})
    if mos is not None and pillar_scores:
        pillar_scores["value"] = round(min(100, max(0, 50 + mos)))
        cached["pillarScores"] = pillar_scores
        overall_score = round(sum(pillar_scores.values()) / len(pillar_scores))
        cached["score"] = overall_score
        cached["scoreLabel"] = _score_label(overall_score, mos, lang)

        discount_label = (_BADGE_CATALOG_EN if lang == "en" else _BADGE_CATALOG_ES)["discount"]
        badges = list(cached.get("badges") or [])
        has_discount = discount_label in badges
        if mos >= 25 and not has_discount and len(badges) < 3:
            badges.append(discount_label)
            cached["badges"] = badges
        elif mos < 25 and has_discount:
            cached["badges"] = [b for b in badges if b != discount_label]

    return cached


def _blank_unverified_valuation_diagnostic(cached: dict, lang: str = "es", reason: str = "reconciliation_failed") -> dict:
    """2026-11-24 hardening pass (Diego: "nunca se presenten valores
    financieros no verificados como si fueran actuales"). Called ONLY when
    `_apply_authoritative_valuation_diagnostic` could not even attempt its
    check — i.e. the Supabase read itself raised (an outage, not merely
    "no row") — so there is no way to know whether this cache entry's
    numbers are still correct. Rather than silently serving them (the
    exact failure mode of the original incident, now narrowed to this one
    outage window instead of happening by default), every valuation-
    dependent field is explicitly blanked and `valuationVerified=False` +
    `valuationUnavailableReason` are set so the frontend can show an
    honest "no se pudo verificar" state instead of a number.

    Deliberately narrow: only touches `valuation.*` fields, `score`,
    `scoreLabel`, `pillarScores["value"]`, and the discount badge — never
    `companyName`/`sector`/`moatPoints`/`competitorComparison`/
    `financialHealth`/`oneLinerPitch`/`investmentThesis`/`noiseVsReality`/
    `actionPlan`/etc., none of which represent a number this outage makes
    unverifiable. Those keep rendering normally (Diego: "el contenido
    educativo independiente de la valuación pueda seguir disponible")."""
    from app.services.company_diagnostic_service import _BADGE_CATALOG_ES, _BADGE_CATALOG_EN

    cached = dict(cached)
    valuation = dict(cached.get("valuation") or {})
    for field in ("baseFairValue", "conservative", "optimistic", "marginOfSafetyPercent"):
        valuation[field] = None
    for field in _VALUATION_DEPENDENT_SUBFIELDS:
        valuation[field] = None
    cached["valuation"] = valuation
    cached["valuationVerified"] = False
    cached["valuationUnavailableReason"] = reason
    cached["valuationAsOf"] = None

    pillar_scores = dict(cached.get("pillarScores") or {})
    if "value" in pillar_scores:
        pillar_scores["value"] = None
        cached["pillarScores"] = pillar_scores
    cached["score"] = None
    cached["scoreLabel"] = None

    discount_label = (_BADGE_CATALOG_EN if lang == "en" else _BADGE_CATALOG_ES)["discount"]
    badges = cached.get("badges")
    if badges:
        cached["badges"] = [b for b in badges if b != discount_label]

    return cached


def _with_live_price_diagnostic(cached: dict, ticker: str, lang: str = "es") -> dict:
    """Fetch-then-overlay convenience wrapper around
    _apply_live_quote_diagnostic, for callers that don't already need the
    quote fetch to run concurrently with something else (see
    _company_diagnostic_result for the concurrent version)."""
    return _apply_live_quote_diagnostic(cached, fh_quote(ticker), lang)


async def _get_user_profile_safe(user_id: str):
    """Wraps market._get_user_profile (a blocking sync DB call made directly
    inside async routes throughout this file) in a thread so it can never
    block the event loop, plus retries on a transient failure — this is
    the premium-gate check for every screener/quick-analysis endpoint, and a
    single flaky read here must never look identical to "not premium" to a
    real Premium user.

    Also retries a `None` return, not just a raised exception —
    market._get_user_profile itself never raises (it catches its own
    Supabase/parse errors internally, see its own docstring/comment), so a
    transient read hiccup there surfaces as a plain `None`, indistinguishable
    from "this user genuinely has no profile row" unless retried here too
    (2026-08-26, Diego: a real Premium user's own search hit this — profile
    confirmed intact in the DB seconds later, so the first read was
    transient, not a real missing-profile case)."""
    result = None
    for attempt in range(3):
        try:
            result = await asyncio.to_thread(_get_user_profile, user_id)
        except Exception as exc:
            logger.error("_get_user_profile_safe(%s): attempt %d raised: %s", user_id, attempt + 1, exc)
            result = None
        if result is not None:
            return result
        if attempt < 2:
            await asyncio.sleep(0.3 * (attempt + 1))
    logger.warning("_get_user_profile_safe(%s): no profile after %d attempts", user_id, attempt + 1)
    return None


_NAME_STOPWORDS_RE = re.compile(r"\b(inc|incorporated|corp|corporation|co|company|the|ltd|plc|group|holdings?|class [a-z])\b")


def _normalize_company_name(s: str) -> str:
    s = s.lower().replace("&", " and ")
    s = re.sub(r"\([^)]*\)", " ", s)  # "Coca-Cola Company (The)" -> drop "(The)"
    s = re.sub(r"[.,'’-]", " ", s)    # hyphen -> space so "Coca-Cola" matches "coca cola"
    s = _NAME_STOPWORDS_RE.sub(" ", s)
    return re.sub(r"\s+", " ", s).strip()


def _match_universe(query: str) -> str | None:
    """Tries the curated UNIVERSE list (real, well-known US tickers this app
    already screens — see UNIVERSE above) BEFORE ever hitting an external
    search provider. Confirmed live (2026-08-18) that Finnhub/Yahoo's global
    symbol search happily returns a same-named but wrong-exchange/wrong-
    company ticker for extremely common searches — "nike" -> NIKE.WA
    (Warsaw), "visa" -> VISA.TO (Toronto), "ford" -> FORD.VI (Vienna),
    "coca cola" -> EMBONOR-B.SN (a Chilean bottler) — all real tickers, all
    NOT what a user typing a plain company name into a US-stock screener
    means. Matching the curated list first makes the ~550 tickers this app
    is actually built around resolve correctly and consistently every time,
    no matter how the external search providers are behaving that day;
    anything outside that list still falls through to the existing
    Finnhub/Yahoo chain below exactly as before."""
    q_upper = query.strip().upper()
    for entry in UNIVERSE:
        if entry["ticker"].upper() == q_upper:
            return entry["ticker"]

    q_norm = _normalize_company_name(query)
    if not q_norm:
        return None
    best_ticker, best_score = None, 0
    for entry in UNIVERSE:
        name_norm = _normalize_company_name(entry["name"])
        if not name_norm:
            continue
        if name_norm == q_norm:
            score = 100
        elif name_norm.startswith(q_norm + " ") or q_norm.startswith(name_norm + " "):
            score = 90
        elif re.search(rf"\b{re.escape(q_norm)}\b", name_norm):
            score = 60
        else:
            continue
        if score > best_score:
            best_ticker, best_score = entry["ticker"], score
    return best_ticker


def _resolve_quick_ticker(query: str) -> str | None:
    """Resolves free-text (a ticker or a company name) to a real ticker
    symbol for the quick-analysis search below."""
    # Dual-class tickers (BRK.B, BF.B, ...) are stored/served everywhere
    # downstream (UNIVERSE, FMP, get_fundamental_analysis) with a hyphen
    # (BRK-B), never a dot — a user typing the dot form (how it's commonly
    # written/quoted) was matching neither UNIVERSE nor the literal-ticker
    # trust path below under its real spelling, so it fell through to
    # external search or 404'd downstream as the literal, wrong "BRK.B".
    # Same single-letter-class-suffix rule _yf_symbol already applies for
    # Yahoo Finance lookups (see market.py), applied here before matching.
    from app.services.company_valuation_service import canonicalize_ticker_suffix
    stripped = canonicalize_ticker_suffix(query)

    universe_match = _match_universe(stripped)
    if universe_match:
        return universe_match

    candidate = stripped.upper()
    looks_like_ticker = candidate.replace(".", "").replace("-", "").isalpha() and 1 <= len(candidate) <= 6

    # Only trust the input as a literal ticker when the user typed it in
    # caps already (a deliberate ticker, e.g. "AAPL", "BRK.B") — a plain
    # company name ("Apple", "Tesla", "Nike", "Ford") ALSO passes the same
    # shape check (short, all letters) but isn't a real ticker under that
    # literal spelling. This used to return "APPLE"/"TESLA" as-is and fail
    # every single-word company-name search downstream instead of ever
    # reaching the search below, which would have found AAPL/TSLA.
    if looks_like_ticker and stripped == candidate:
        return candidate

    # Deliberately NOT filtered to "common stock"/"equity" only — Finnhub
    # tags plenty of legitimately searchable, valuable tickers (ADRs, REITs,
    # ETFs, preferred shares) under other `type` strings, and excluding them
    # here was silently telling users "no se pudo identificar esa empresa"
    # for real, valid tickers. Only skip the types that can never resolve to
    # tradeable equity fundamentals (get_fundamental_analysis degrades to a
    # clean 404 downstream for anything else that has no real data).
    _NEVER_RESOLVABLE = {"crypto", "forex", "index"}
    try:
        for r in fh_search(stripped):
            if r.get("symbol") and r.get("type", "").strip().lower() not in _NEVER_RESOLVABLE:
                return r["symbol"]
    except Exception as exc:
        logger.warning("_resolve_quick_ticker(%r): fh_search failed: %s", query, exc)

    # Finnhub found nothing (or is having a bad day) — this search is meant
    # to find ANY US-listed ticker/company, so fall back to an independent
    # second source (Yahoo Finance's symbol search, the same one
    # /market/search already relies on) rather than giving up after a single
    # provider's hiccup.
    try:
        import requests as _requests
        resp = _requests.get(
            "https://query2.finance.yahoo.com/v1/finance/search",
            params={"q": stripped, "lang": "en-US", "region": "US", "quotesCount": 5, "newsCount": 0, "listsCount": 0},
            headers={"User-Agent": "Mozilla/5.0"},
            timeout=6,
        )
        quotes = (resp.json() or {}).get("quotes", [])
        for item in quotes:
            if item.get("symbol") and item.get("quoteType") in ("EQUITY", "ETF"):
                return item["symbol"]
    except Exception as exc:
        logger.warning("_resolve_quick_ticker(%r): Yahoo fallback failed: %s", query, exc)

    # Last resort: both search providers came up empty (or errored) — if the
    # input still has the shape of a real ticker (e.g. lowercase "tsla"),
    # trust it rather than refusing outright. get_fundamental_analysis
    # degrades to a clean 404 downstream if it turns out not to be real.
    if looks_like_ticker:
        return candidate

    return None


def _asdict_or_none(obj) -> Optional[dict]:
    """Converts a dataclass instance (e.g. `IndustryBenchmarks`) to a plain
    JSON-serializable dict, or passes None through — small local helper so
    the quality-engine dataclasses don't need every caller to import
    `dataclasses.asdict` separately."""
    if obj is None:
        return None
    from dataclasses import asdict
    return asdict(obj)


async def _compute_extra_valuations(ticker: str, data: dict, dcf: dict):
    """Relative/Historical Valuation + Industry Benchmarks for quick_analysis's
    single-ticker live search — industry-aware (real `industry`, not just
    `sector`), tighter than the sector-only version get_fundamental_analysis()
    computes for itself. Split out from quick_analysis so the whole block can
    be bounded by one asyncio.wait_for — a stalled peer/history fetch must
    never hang the request past a few seconds; the quick-analysis card just
    degrades to the base DCF result.

    Nuvos AI Fair Value Engine redesign, Incremento 12 — Consensus Engine
    (the archetype-weighted blend of Conservative/Professional DCF/Relative/
    Historical, previously computed here too) is retired: the Nuvos AI Fair
    Value Engine's Bear/Base/Bull is the single number shown to users
    (Incremento 11 — THE FLIP). Relative/Historical stay — they still feed
    the exit multiple anchor (decision #1)."""
    from app.services.fundamental_analysis_service import get_financials
    from app.services.historical_valuation_service import compute_historical_valuation
    from app.services.relative_valuation_service import compute_relative_valuation

    relative_valuation = None
    historical_valuation = None

    price = data.get("current_price")
    shares_out = dcf.get("shares_outstanding")
    total_debt = data.get("total_debt") or 0
    cash = data.get("cash") or 0
    sector = data.get("sector")
    industry = next((u["industry"] for u in UNIVERSE if u["ticker"] == ticker), None)

    fin = await asyncio.to_thread(get_financials, ticker, 10)
    income = fin.get("incomeStatement", {}).get("annual", [])
    balance = fin.get("balanceSheet", {}).get("annual", [])
    cashflow = fin.get("cashFlow", {}).get("annual", [])
    n = min(len(income), len(balance), len(cashflow))
    income, balance, cashflow = income[-n:], balance[-n:], cashflow[-n:]
    latest_income = income[-1] if income else {}
    latest_eps = latest_income.get("Diluted EPS") or latest_income.get("Basic EPS")
    latest_ebitda = latest_income.get("EBITDA")
    fcf_trend_vals = [v for v in (data.get("fcf_trend") or []) if v is not None]
    latest_fcf = fcf_trend_vals[-1] if fcf_trend_vals else None

    if price and shares_out:
        relative_valuation = await asyncio.to_thread(
            compute_relative_valuation, ticker, price, shares_out, latest_eps, latest_ebitda, latest_fcf,
            total_debt, cash, sector, industry,
        )
        if n >= 5:
            historical_valuation = await asyncio.to_thread(
                compute_historical_valuation, ticker, income, balance, cashflow, price, shares_out, total_debt, cash,
                latest_eps, latest_ebitda, latest_fcf,
            )

    # Fase 2, Incremento 1 (Quality Engine — Industry Engine, see
    # /Users/diegoarria/.claude/plans/stateful-painting-flurry.md): real,
    # live peer-derived benchmarks — same peer group this function already
    # resolved above, no separate fetch. `peer_analysis_cache` is returned
    # so the Peer Comparison Engine (Incremento 10, called later in
    # _build_quick_analysis once the company's own Quality Score exists)
    # can reuse the SAME warmed peer analyses instead of re-fetching them —
    # both engines resolve the identical real peer group via
    # `relative_valuation_service._find_peers`.
    from app.services.quality.industry_engine import compute_industry_benchmarks
    peer_analysis_cache: dict = {}
    industry_benchmarks = compute_industry_benchmarks(ticker, sector, industry, analysis_cache=peer_analysis_cache)

    return relative_valuation, historical_valuation, industry_benchmarks, peer_analysis_cache


_QUICK_ANALYSIS_CACHE_TTL = 90 * 24 * 3600  # 3 months — a ceiling, not the real invalidation trigger.
# The DCF+AI analysis is only actually stale once the company reports new
# earnings (see _latest_reported_earnings_period), which is checked on every
# cache hit; this TTL just guarantees a hard refresh even for a ticker that
# somehow never reports again. The live price is never subject to this at
# all — see _with_live_price.


def _quick_analysis_cache_key(ticker: str, lang: str, tier: str = "free") -> str:
    # tier: "free" (default, unsuffixed — same key every pre-existing caller
    # already uses, incl. watchlist.py/smart_alerts_service.py) holds the
    # zero-Claude-cost templated summary; "premium" is a SEPARATE cache
    # entry holding the real AI-generated narrative. Two tiers must never
    # share one entry — Diego, 2026-09-07: "cero tokens de gasto para los
    # usuarios gratis, para los premium mantenlo personalizado" — a shared
    # key would leak whichever tier searched a ticker first onto the other.
    suffix = ":premium" if tier == "premium" else ""
    # v13 — bumped for methodology audit round 5 — mandatory per-share Fair
    # Value Engine (see /Users/diegoarria/.claude/plans/cosmic-munching-
    # crown.md): GQV's growth-evidence hierarchy has a new top-priority
    # per-share-compounded tier (real revenue CAGR × real buyback yield),
    # and the legacy DCF/Reverse DCF now use a real per-year shrinking
    # share count. A v12 entry predates all of this.
    # v11 — bumped for methodology audit round 2 (see /Users/diegoarria/
    # .claude/plans/cosmic-munching-crown.md): net cash now includes Long
    # Term Investments (real liquidity was understated for companies
    # holding long-duration marketable securities, e.g. Apple), plus new
    # `pe_ratio_forward`/`pe_on_normalized_eps`/`pe_gaap` fields. A v10
    # entry predates all of this.
    # v10 — bumped for the FCF maintenance/growth-CapEx normalization fix
    # (see /Users/diegoarria/.claude/plans/cosmic-munching-crown.md,
    # methodology audit): `_fcf_margin_adjustment`'s input now uses
    # maintenance-capex-only FCF instead of OCF-minus-total-CapEx, changing
    # the Fair P/E and Fair Value scenarios for capex-heavy tickers, plus a
    # new `fcf_assumptions`/`wacc_details` transparency block inside
    # `gqv_fair_value`. A v9 entry has neither.
    # v9 — bumped for Nuvos Fair Value Engine V2 Phases 1-4 (2026-08-12/13,
    # see /Users/diegoarria/.claude/plans/cosmic-munching-crown.md): Phase 1
    # changed REAL fair-value outputs for real tickers (structural earnings
    # states now reclassify several companies from "elevated" to
    # "structurally_elevated", changing `high_growth_years`/moat duration
    # and the resulting Bear/Base/Bull scenarios); Phases 2-4 added new
    # fields entirely absent from any older cached entry
    # (`business_economics`, `uncertainty_profile`, `outlier_flags`). A v8
    # entry has none of this — without this bump, previously-viewed tickers
    # keep serving pre-Phase-1 fair values and are missing every Phase 2-4
    # field for up to 90 more days.
    # v7 — bumped for the Nuvos Fair Value Engine (Growth + Quality + Value)
    # becoming PRIMARY over the DCF (see /Users/diegoarria/.claude/plans/
    # cosmic-munching-crown.md and the methodology audit that followed it):
    # `gqv_fair_value`/`valuation_source` are new top-level-consumed fields,
    # `intrinsic_value_base`/`margin_of_safety_pct` now resolve through
    # `_primary_valuation` (GQV first, DCF fallback) instead of always
    # reading the DCF's own scenarios, and the DCF panel itself is relabeled
    # as a cross-check on web whenever GQV is primary. A stale v6 entry has
    # no `gqv_fair_value` at all and still points `intrinsic_value_base` at
    # the DCF unconditionally — without this bump, every previously-viewed
    # ticker (this includes AAPL, confirmed via a live screenshot showing
    # the old DCF-only panel post-deploy) keeps serving pre-GQV numbers
    # under the new primary-engine UI for up to 90 more days.
    # v6 — bumped because avg_roic (fundamental_analysis_service.py) switched
    # from a flat historical mean to the same recency-weighted average
    # already used for operating margin. The flat mean let a company's
    # oldest, deeply loss-making years drag nuvos_fair_value's whole
    # avg_roic > 0 gate negative even after it turned durably profitable —
    # Spotify got NO fair value at all, Uber got a near-zero/broken one.
    # Also fixed the AI narrative permanently crashing (KeyError) for every
    # financial-sector ticker (AXP, NU, JPM, ...) — silently falling back to
    # generic text regardless of how good the underlying numbers were. Every
    # ticker's numbers may have changed, and financial tickers' summaries
    # were always broken before — without this bump, both keep serving
    # broken v5 data for up to 90 more days.
    # v5 — bumped for the "Calidad de la valuación" model-confidence card
    # (see /Users/diegoarria/.claude/plans/stateful-painting-flurry.md):
    # added years_available/beta to the response.
    # v4 — bumped for the "Modelo Completo" interactive DCF builder (see
    # /Users/diegoarria/.claude/plans/stateful-painting-flurry.md): added
    # per-scenario yearly/waterfall fields, fcf_conversion_pct,
    # exit_multiple_ladder, and revenue CAGR/Wall Street growth reference
    # fields to nuvos_fair_value. A stale v3 entry would just be missing
    # these keys client-side (None-shaped), not wrong, but the redesign
    # discipline is to always bump on a payload-shape change.
    # v3 — bumped for the Nuvos AI Fair Value Engine redesign (Incrementos
    # 1-16, see /Users/diegoarria/.claude/plans/stateful-painting-flurry.md):
    # the ENTIRE valuation computation changed (exit-multiple terminal
    # value, Bear/Base/Bull scenarios, THE FLIP re-deriving fair_value_range/
    # confidence_meter from them, Consensus/Monte Carlo/manual-calculator
    # fields removed from the response shape). A cache entry computed before
    # this redesign is only invalidated by new earnings, which has nothing
    # to do with a code change — without this bump, every ticker keeps
    # serving pre-redesign numbers under the new UI for up to 90 more days.
    # v2 — bumped so a stale English-requested cache entry generated before
    # the "summary"/"blurb" schema's hardcoded "español" instruction was
    # fixed (it silently overrode the top-level language directive) doesn't
    # keep serving Spanish text under an English UI for its remaining TTL.
    # v12 — bumped for methodology audit round 3 (see /Users/diegoarria/
    # .claude/plans/cosmic-munching-crown.md): ROIC operating-invested-
    # capital fallback (buyback-compressed equity), and the AI narrative
    # prompt now cites the real GQV-first fair value instead of the legacy
    # DCF number. A v11 entry predates both.
    # v14 — bumped 2026-08-19: shares_outstanding now derives from
    # marketCapitalization/price instead of the raw Finnhub shareOutstanding
    # field (fixes a ~1500x-inflated fair value for dual-class tickers like
    # BRK.B, whose profile2 shareOutstanding was company-wide Class-A-
    # equivalent while price was the real Class B quote). A v13 entry has
    # the wrong shares_outstanding baked in for any dual-class ticker.
    # v15 — bumped 2026-08-19: financial-sector `sector_model_note` now set
    # when `valuation_sanity_warning` fires (previously computed and
    # discarded). A v14 entry has no caution note for a ticker like BRK.B
    # even when the sanity check would have flagged it.
    # v16 — bumped 2026-08-19: financial-sector dcf now carries
    # pe_on_normalized_eps (fixes a real 404 for tickers like BRK.B whose
    # trailing GAAP EPS + Yahoo forward estimate were both unavailable).
    # v17 — bumped 2026-09-06: the dual-track fair value engine (earnings
    # track + FCF/DCF recovery track blend) became PRIMARY over the old
    # P/E-only engine, plus ~10 sector-specific fixes landed the same day
    # (BRK.B P/B clamp, REIT exclusion actually working, cyclical margin
    # floor, CROX/turnaround classification gate, LIN/XOM fair-P/E band
    # widening + band-degeneracy fix, TRGP structural-improvement
    # detection, BABA/NVO FX conversion + FX-lookup-failure fix, TTVO
    # legacy-DCF mixed-regime gate, historical P/E recency-weighting).
    # A v16 entry was computed with the pre-rewrite engine and none of
    # these fixes — without this bump, every previously-viewed ticker
    # keeps serving the old numbers for up to 90 more days regardless of
    # what's deployed.
    return f"quick_analysis:v17:{lang}:{ticker}{suffix}"


async def _build_quick_analysis(ticker: str, lang: str, use_ai: bool = True) -> dict:
    """Computes the full quick-analysis payload for one ticker+lang — the
    real DCF engine plus a short AI narrative. Pure compute: doesn't touch
    cache or the per-user thesis-event log, so it can be called both by the
    /quick-analysis route (cache miss path) and by worker.py's cache-warming
    job for the screen's default ticker, without depending on a request or
    user_id.

    use_ai=False skips the Claude call entirely (zero tokens) and returns a
    templated summary instead — Diego, 2026-09-07: free/guest searches must
    never spend tokens, even on a ticker no one has ever searched before;
    only Premium gets the real AI narrative. The real numbers (DCF, fair
    value, margin of safety) are unaffected either way — those were always
    pure computation, never LLM-derived."""
    import time

    from app.services.fundamental_analysis_service import get_fundamental_analysis
    try:
        # Bounded so a stalled FMP/Finnhub call can never hang this endpoint
        # indefinitely — the frontend gets a fast, clear failure to retry
        # instead of an infinite spinner on a screen that must always open.
        # _compute_peer_dependent_data=False: this function computes its OWN, better
        # (industry-aware, not just sector-aware) Consensus a few lines
        # below via _compute_extra_valuations — paying for get_fundamental_
        # analysis's internal sector-only Consensus too would just be
        # duplicate peer-fetching for a result this overwrites anyway (see
        # combine_fair_value_range call below).
        data = await asyncio.wait_for(
            asyncio.to_thread(get_fundamental_analysis, ticker, _compute_peer_dependent_data=False), timeout=20.0,
        )
    except Exception as exc:
        # A real data-provider hiccup (FMP/Finnhub timeout, rate limit,
        # malformed response) must never surface as a raw 500 — this
        # search box is meant to never fail visibly to the user.
        logger.error("quick_analysis(%s): get_fundamental_analysis failed: %s", ticker, exc, exc_info=True)
        raise HTTPException(status_code=503, detail=f"No pudimos obtener los datos financieros de {ticker} en este momento. Intenta de nuevo en unos segundos.")
    if data and data.get("is_etf"):
        raise HTTPException(status_code=422, detail={"is_etf": True, "ticker": ticker, "message": data["message"]})
    if not data or not data.get("dcf"):
        raise HTTPException(status_code=404, detail=f"No hay suficientes datos financieros reales para calcular el valor intrínseco de {ticker}")

    # The AI narrative is a nice-to-have layer on top of the real DCF
    # numbers already in `data` — a Claude timeout/error must degrade to a
    # plain-numbers card, never take down the whole request. For use_ai=
    # False (free/guest tier) we take that same degraded shape proactively,
    # never calling Claude at all.
    async def _get_ai_result() -> dict:
        if not use_ai:
            return {
                "summary": (
                    "The AI-generated narrative is a Premium feature. The real numbers above (fair value, margin of safety) are just as accurate without it."
                    if lang == "en" else
                    "El resumen narrativo con IA es una función Premium. Las cifras reales de arriba (valor justo, margen de seguridad) son igual de precisas sin él."
                ),
                "business_understanding_stars": None, "business_understanding_reason": "", "checklist_reasons": {},
            }
        try:
            return await asyncio.wait_for(ai_service.generate_quick_valuation_summary(data, lang=lang), timeout=20.0)
        except Exception as exc:
            logger.error("quick_analysis(%s): generate_quick_valuation_summary failed: %s", ticker, exc, exc_info=True)
            return {
                "summary": (
                    "We couldn't generate the AI summary right now. The real numbers above are still accurate."
                    if lang == "en" else
                    "No pudimos generar el resumen con IA en este momento. Las cifras reales de arriba siguen siendo correctas."
                ),
                "business_understanding_stars": None, "business_understanding_reason": "", "checklist_reasons": {},
            }
    dcf = data["dcf"]
    # Nuvos Fair Value Engine (Growth + Quality + Value) — primary whenever
    # it produced a real, gate-passed result for this ticker; same fallback
    # logic the Oportunidades screener already applies. See
    # /Users/diegoarria/.claude/plans/cosmic-munching-crown.md.
    from app.services.undervalued_screener_service import _primary_valuation
    _primary = _primary_valuation(dcf)

    # Relative/Historical Valuation + Industry Benchmarks — computed live
    # here for this ONE ticker (unlike the weekly screener's whole-universe
    # batch, a single-ticker peer/history fetch is cheap enough for a live
    # search) and cached alongside the rest of this response for 24h, so a
    # repeat search of the same ticker never re-pays this cost. A failure
    # here must never break the base DCF result — the quick-analysis card
    # degrades to showing only the base Fair Value Range.
    #
    # Nuvos AI Fair Value Engine redesign, Incremento 11 (THE FLIP) —
    # `fair_value_range` is just this ticker's own Bear/Base/Bull scenarios
    # (already computed inside get_fundamental_analysis, on
    # `dcf["nuvos_fair_value"]`), not refreshed from anything computed here.
    # Consensus Engine itself is retired (Incremento 12).
    async def _get_extra_valuations() -> tuple:
        try:
            return await asyncio.wait_for(_compute_extra_valuations(ticker, data, dcf), timeout=15.0)
        except Exception as exc:
            logger.warning("quick_analysis(%s): valuation engine (relative/historical/industry) failed: %s", ticker, exc)
            return None, None, None, {}

    # Diego, 2026-09-09 (perf audit): the AI narrative and the relative/
    # historical/industry valuation engine both depend only on `data`/`dcf`
    # above, never on each other — they used to run one after another
    # (up to 20s + 15s of sequential timeout budget) for no reason.
    ai_result, (relative_valuation, historical_valuation, industry_benchmarks, peer_analysis_cache) = await asyncio.gather(
        _get_ai_result(), _get_extra_valuations(),
    )

    # 7-point investment checklist — item 1 (Entender el negocio) is Claude's
    # qualitative judgment from ai_result above; items 2-7's "stars" ratings
    # are real, computed by fundamental_analysis_service, and their "reason"
    # text is Claude's nuanced explanation grounded in real multi-factor
    # evidence (see undervalued_screener_service._finalize_checklist, reused
    # here so both entry points merge identically).
    from app.services.undervalued_screener_service import _finalize_checklist
    try:
        _finalize_checklist(data, {
            "key": "business_understanding",
            "name": "Entender el negocio" if lang != "en" else "Understanding the business",
            "stars": ai_result.get("business_understanding_stars"),
            "reason": ai_result.get("business_understanding_reason", ""),
        }, ai_result.get("checklist_reasons"))
        checklist = data.get("checklist")
    except Exception as exc:
        logger.error("quick_analysis(%s): _finalize_checklist failed: %s", ticker, exc, exc_info=True)
        checklist = None

    # DCF calculator inputs (frontend "Calculadora de Valor Intrínseco") —
    # re-derived independently from `data`/`dcf` rather than reusing locals
    # from _compute_extra_valuations, since that call may have timed out or
    # raised before producing anything.
    _fcf_trend_vals = [v for v in (data.get("fcf_trend") or []) if v is not None]
    current_fcf = _fcf_trend_vals[-1] if _fcf_trend_vals else None
    net_cash = (data.get("cash") or 0) - (data.get("total_debt") or 0)
    shares_outstanding = dcf.get("shares_outstanding")
    from app.services.undervalued_screener_service import build_dcf_guidance
    dcf_assumptions = build_dcf_guidance(dcf, data.get("thesis_scores"))

    # Confidence Meter v3 (Fase 1, Incremento 5 — Parte F; extended Fase 1.5,
    # Incremento 18). Nuvos AI Fair Value Engine redesign, Incremento 11
    # (THE FLIP) — no longer passes `method_values`: Consensus, its source,
    # is retired from display (Incremento 12), so "method agreement" now
    # degrades to `fair_value_range`'s own dispersion, which IS the real
    # Bear<->Bull spread of the single engine (see combine_fair_value_range
    # and confidence_engine.py's docstring) — `dispersion_source` reports
    # `"bear_bull_dispersion"` for every ticker now, not a proxy label.
    # financial_statement_quality_score/management_consistency_score were
    # already computed once inside get_fundamental_analysis() (network-free)
    # and are just read back from `dcf` here, never re-derived.
    from app.services.valuation.confidence_engine import compute_confidence_meter_v3
    thesis_scores = data.get("thesis_scores") or {}
    confidence_meter_v3 = compute_confidence_meter_v3(
        predictability_score=dcf.get("confidence_score"),
        years_available=data.get("data_years_available", 0),
        fair_value_range=dcf.get("fair_value_range") or {},
        liquidity_ok=(data.get("liquidity_gate") or {}).get("paso", True),
        business_quality_score=thesis_scores.get("business_quality"),
        financial_strength_score=thesis_scores.get("financial_strength"),
        financial_statement_quality_score=dcf.get("financial_statement_quality_score"),
        management_consistency_score=dcf.get("management_consistency_score"),
    )

    # Fase 2, Incremento 2 (Quality Engine — "¿qué tan buena es esta
    # empresa?", completely independent of the DCF/price above — see
    # /Users/diegoarria/.claude/plans/stateful-painting-flurry.md).
    # Extraction logic lives once in quality_engine.py (also used by
    # nif_service.py's business_quality pillar, Incremento 3) — never
    # duplicated across callers.
    from app.services.quality.quality_engine import build_quality_score_from_analysis
    quality_result = build_quality_score_from_analysis(data)
    quality_engine_result = {
        "quality_score": quality_result.quality_score,
        "profitability_score": quality_result.profitability_score,
        "margins_score": quality_result.margins_score,
        "cash_flow_score": quality_result.cash_flow_score,
        "growth_score": quality_result.growth_score,
        "balance_sheet_score": quality_result.balance_sheet_score,
        "factors": [
            {"name": f.name, "value": f.value, "score": f.score, "reason": f.reason} for f in quality_result.factors
        ],
    }

    # Fase 2, Incremento 10 (Peer Comparison Engine — Parte J). Reuses the
    # exact real peer group `industry_benchmarks` above already resolved
    # (`peer_analysis_cache`, warmed by `_compute_extra_valuations`) — no
    # second peer-finding pass, no re-fetched peer analyses.
    from app.services.quality.peer_comparison_engine import compute_quality_peer_comparison
    industry_for_peers = next((u["industry"] for u in UNIVERSE if u["ticker"] == ticker), None)
    peer_comparison_result_obj = compute_quality_peer_comparison(
        ticker, data.get("sector"), industry_for_peers,
        company_quality_score=(quality_result.quality_score if quality_result.has_any_signal else None),
        analysis_cache=peer_analysis_cache,
    )
    peer_comparison_result = (
        {
            "peer_count": peer_comparison_result_obj.peer_count,
            "peers_used": peer_comparison_result_obj.peers_used,
            "company_quality_score": peer_comparison_result_obj.company_quality_score,
            "quality_score_percentile": peer_comparison_result_obj.quality_score_percentile,
            "quality_score_rank": peer_comparison_result_obj.quality_score_rank,
            "peer_quality_scores": [
                {
                    "ticker": s.ticker, "quality_score": s.quality_score, "roic_pct": s.roic_pct,
                    "operating_margin_pct": s.operating_margin_pct, "revenue_cagr_pct": s.revenue_cagr_pct,
                }
                for s in peer_comparison_result_obj.peer_quality_scores
            ],
        }
        if peer_comparison_result_obj is not None else None
    )

    # Fase 2, Incremento 10 (Deterioration Engine — Parte K). Mechanical
    # first-half-vs-second-half trend DIRECTION on the same real multi-year
    # arrays every other Fase 2 engine already reuses — complements (never
    # duplicates) the Moat Engine's non-directional CV-based stability.
    from app.services.quality.deterioration_engine import compute_deterioration_signals
    fcf_trend_for_deterioration = data.get("fcf_trend") or []
    revenue_trend_for_deterioration = data.get("revenue_trend") or []
    fcf_margin_trend_for_deterioration = [
        (f / r) * 100 if f is not None and r else None
        for f, r in zip(fcf_trend_for_deterioration, revenue_trend_for_deterioration)
    ]
    deterioration_result_obj = compute_deterioration_signals(
        roic_trend=data.get("roic_trend") or [],
        operating_margin_trend=data.get("operating_margin_trend") or [],
        net_margin_trend=data.get("net_margin_trend") or [],
        fcf_margin_trend=fcf_margin_trend_for_deterioration,
        revenue_trend=revenue_trend_for_deterioration,
    )
    deterioration_result = {
        "deteriorating_count": deterioration_result_obj.deteriorating_count,
        "improving_count": deterioration_result_obj.improving_count,
        "stable_count": deterioration_result_obj.stable_count,
        "highest_concern": deterioration_result_obj.highest_concern,
        "factors": [
            {"name": f.name, "direction": f.direction, "change_pct": f.change_pct, "reason": f.reason}
            for f in deterioration_result_obj.factors
        ],
    }

    # Fase 2, Incremento 7 (Moat Engine — deterministic score only, Parte B).
    # Reuses avg_roic_pct/growth_buildup already computed for the DCF and
    # the industry_benchmarks computed above (same peer group, no second
    # fetch). The AI-narrated 11-moat-type qualitative deep dive is
    # deliberately NOT called here (real network + AI cost per request) —
    # it's wired into nif_service.build_nif_dashboard instead, alongside
    # that flow's existing parallel AI narration calls.
    from app.services.quality.moat_engine import compute_moat_score
    growth_buildup = dcf.get("growth_buildup") or {}
    op_margin_trend_for_moat = data.get("operating_margin_trend") or []
    op_margin_valid = [v for v in op_margin_trend_for_moat if v is not None]
    avg_operating_margin_pct = round(sum(op_margin_valid) / len(op_margin_valid), 1) if op_margin_valid else None
    gross_margin_trend_for_moat = data.get("gross_margin_trend") or []
    gross_margin_latest_pct = next((v for v in reversed(gross_margin_trend_for_moat) if v is not None), None)
    moat_result_obj = compute_moat_score(
        avg_roic_pct=growth_buildup.get("avg_roic_pct"), roic_trend=data.get("roic_trend") or [],
        avg_operating_margin_pct=avg_operating_margin_pct, operating_margin_trend=op_margin_trend_for_moat,
        gross_margin_latest_pct=gross_margin_latest_pct,
        industry_median_roic_pct=(industry_benchmarks.median_roic_pct if industry_benchmarks else None),
        industry_median_operating_margin_pct=(industry_benchmarks.median_operating_margin_pct if industry_benchmarks else None),
    )
    moat_engine_result = {
        "moat_score": moat_result_obj.moat_score,
        "roic_premium_score": moat_result_obj.roic_premium_score,
        "margin_premium_score": moat_result_obj.margin_premium_score,
        "stability_score": moat_result_obj.stability_score,
        "factors": [
            {"name": f.name, "value": f.value, "score": f.score, "reason": f.reason} for f in moat_result_obj.factors
        ],
    }

    # Fase 2, Incremento 9 (Conviction Engine — Parte H). Pure synthesis of
    # three already-computed real scores above (quality_score, moat_score,
    # moat's own stability_score) plus the real CAPM beta the DCF engine
    # already computed for WACC (dcf["wacc_details"]["beta"]) — zero new
    # fetches, zero AI.
    from app.services.quality.conviction_engine import compute_conviction_score
    conviction_result_obj = compute_conviction_score(
        quality_score=quality_result.quality_score if quality_result.has_any_signal else None,
        moat_score=moat_result_obj.moat_score if moat_result_obj.has_any_signal else None,
        stability_score=moat_result_obj.stability_score,
        beta=(dcf.get("wacc_details") or {}).get("beta"),
    )
    conviction_engine_result = {
        "conviction_score": conviction_result_obj.conviction_score,
        "quality_score": conviction_result_obj.quality_score,
        "moat_score": conviction_result_obj.moat_score,
        "stability_score": conviction_result_obj.stability_score,
        "beta_score": conviction_result_obj.beta_score,
        "factors": [
            {"name": f.name, "value": f.value, "score": f.score, "reason": f.reason} for f in conviction_result_obj.factors
        ],
    }

    # Fase 2, Incremento 4 (Capital Allocation Engine — "¿cómo administra
    # el capital esta empresa?", Parte C). Reuses buyback_rate_pct/
    # payout_ratio_pct already computed for management_capital_allocation
    # evidence, and the reinvestment_rate_trend the DCF engine already
    # builds — the only NEW work here is checking real historical buyback
    # timing against real prices.
    from app.services.quality.capital_allocation_engine import compute_capital_allocation_score
    mgmt_evidence = (data.get("checklist_evidence") or {}).get("management_capital_allocation") or {}
    payout_ratio_pct = mgmt_evidence.get("payout_ratio_pct")
    capital_allocation_result_obj = compute_capital_allocation_score(
        ticker=ticker, current_price=data.get("current_price"),
        implied_shares_trend=data.get("implied_shares_trend") or [],
        fiscal_period_dates=data.get("fiscal_period_dates") or [],
        dividends_paid_trend=data.get("dividends_paid_trend") or [],
        reinvestment_rate_trend=data.get("reinvestment_rate_trend") or [],
        buyback_rate_pct=mgmt_evidence.get("buyback_rate_pct"),
        payout_ratio=(payout_ratio_pct / 100) if payout_ratio_pct is not None else None,
    )
    capital_allocation_result = {
        "capital_allocation_score": capital_allocation_result_obj.capital_allocation_score,
        "buyback_timing_score": capital_allocation_result_obj.buyback_timing_score,
        "dividend_consistency_score": capital_allocation_result_obj.dividend_consistency_score,
        "reinvestment_quality_score": capital_allocation_result_obj.reinvestment_quality_score,
        "buyback_years": [
            {
                "fiscal_period": b.fiscal_period, "shares_reduced_pct": b.shares_reduced_pct,
                "price_at_buyback": b.price_at_buyback, "current_price": b.current_price,
                "looks_good_in_hindsight": b.looks_good_in_hindsight,
            }
            for b in capital_allocation_result_obj.buyback_years
        ],
        "factors": [
            {"name": f.name, "value": f.value, "score": f.score, "reason": f.reason}
            for f in capital_allocation_result_obj.factors
        ],
        "acquisitions_note": capital_allocation_result_obj.acquisitions_note,
    }

    # Fase 2, Incremento 5 (Earnings Quality Engine — Parte E). Reuses
    # data_validation (Fase 1's accounting cross-check) and the margin/FCF/
    # net-income trends already computed; sbc_latest is the one new field
    # (added to fundamental_analysis_service.py's return dict this
    # increment — the raw statement field was already fetched, just never
    # read downstream).
    from app.services.quality.earnings_quality_engine import compute_earnings_quality
    fcf_trend_for_eq = data.get("fcf_trend") or []
    revenue_trend_for_eq = data.get("revenue_trend") or []
    earnings_quality_result_obj = compute_earnings_quality(
        sbc_latest=data.get("sbc_latest"),
        revenue_latest=(revenue_trend_for_eq[-1] if revenue_trend_for_eq else None),
        fcf_latest=(fcf_trend_for_eq[-1] if fcf_trend_for_eq else None),
        data_validation=data.get("data_validation"),
        gross_margin_trend=data.get("gross_margin_trend") or [], operating_margin_trend=data.get("operating_margin_trend") or [],
        net_margin_trend=data.get("net_margin_trend") or [],
        fcf_trend=fcf_trend_for_eq, net_income_trend=data.get("net_income_trend") or [],
        years=data.get("years") or [],
        revenue_cagr_pct=data.get("revenue_cagr_pct"), fcf_cagr_pct=data.get("fcf_cagr_pct"),
    )
    earnings_quality_result = {
        "alert_count": earnings_quality_result_obj.alert_count,
        "highest_severity": earnings_quality_result_obj.highest_severity,
        "sbc_to_revenue_pct": earnings_quality_result_obj.sbc_to_revenue_pct,
        "sbc_to_fcf_pct": earnings_quality_result_obj.sbc_to_fcf_pct,
        "alerts": [
            {"key": a.key, "severity": a.severity, "description": a.description, "evidence": a.evidence}
            for a in earnings_quality_result_obj.alerts
        ],
        "acquisitions_note": earnings_quality_result_obj.acquisitions_note,
    }

    result = {
        "ticker": data["ticker"],
        "company_name": data.get("company_name"),
        "sector": data.get("sector"),
        "price": data.get("current_price"),
        "change_pct": data.get("change_pct"),
        "exchange": data.get("exchange"),
        "current_fcf": current_fcf,
        "net_cash": net_cash,
        "shares_outstanding": shares_outstanding,
        "dcf_assumptions": dcf_assumptions,
        "intrinsic_value_base": _primary["intrinsic_value_base"],
        "expected_value_per_share": dcf.get("expected_value_per_share"),
        "margin_of_safety_pct": _primary["margin_of_safety_pct"],
        "valuation_source": _primary["valuation_source"],
        "implied_growth_pct": dcf.get("implied_growth_pct"),
        "yearly_detail": dcf.get("yearly_detail"),
        "pv_of_fcf_sum": dcf.get("pv_of_fcf_sum"),
        "pv_of_terminal_value": dcf.get("pv_of_terminal_value"),
        "enterprise_value": dcf.get("enterprise_value"),
        "total_debt": dcf.get("total_debt"),
        "cash": dcf.get("cash"),
        "thesis_scores": data.get("thesis_scores"),
        "composite_score": data.get("composite_score"),
        "fair_value_range": dcf.get("fair_value_range"),
        "confidence_meter": confidence_meter_v3 or dcf.get("confidence_meter"),
        "market_expectations": dcf.get("market_expectations"),
        # Fase 1, Incremento 4 (see /Users/diegoarria/.claude/plans/stateful-painting-flurry.md):
        # sensitivity_matrix lets the frontend stop reimplementing its own
        # client-side heatmap and show the REAL backend matrix instead;
        # reverse_dcf_sanity_check/expectations_investing expose the
        # reverse-DCF the backend already solves for (Parte E); driver_based_
        # valuation/sector_model_note are the Incremento 2/3 additions.
        #
        # `scenarios`/`probability_weights` (the pessimistic/base/optimistic
        # weighting UI) are no longer exposed here — Nuvos AI Fair Value
        # Engine redesign, Incremento 15: ScenarioWeightingPanel is retired,
        # replaced by the Bear/Base/Bull panel. `dcf["probability_weights"]`
        # itself is untouched — it still feeds expected_value_per_share and
        # the AI context builder internally.
        "sensitivity_matrix": dcf.get("sensitivity_matrix"),
        "reverse_dcf_sanity_check": dcf.get("reverse_dcf_sanity_check"),
        "expectations_investing": dcf.get("expectations_investing"),
        "driver_based_valuation": dcf.get("driver_based_valuation"),
        # Fase 1.5, Incrementos 4/5/8 (see /Users/diegoarria/.claude/plans/
        # stateful-painting-flurry.md) — same shadow-mode discipline as
        # driver_based_valuation above: computed on every request, not yet
        # the production number. Exposed here so the frontend's Profesional-
        # tier preview panel (Incremento 9) can show them; NOT wired into
        # the primary valuation display until the production flip
        # (Incremento 7, blocked on the validation harness).
        "driver_based_scenarios": dcf.get("driver_based_scenarios"),
        "driver_based_sensitivity_matrix": dcf.get("driver_based_sensitivity_matrix"),
        "driver_based_value_drivers": dcf.get("driver_based_value_drivers"),
        # Nuvos AI Fair Value Engine — one engine, three named scenarios
        # (Bear/Base/Bull); the primary valuation since the flip (Incremento
        # 11) — see combine_fair_value_range.
        "nuvos_fair_value": dcf.get("nuvos_fair_value"),
        # Nuvos Fair Value Engine (Growth + Quality + Value) — see
        # /Users/diegoarria/.claude/plans/cosmic-munching-crown.md. ADDED
        # alongside `nuvos_fair_value` above (unrelated name collision — that
        # key is the DCF + exit-multiple model), exposed as an experimental/
        # secondary panel on web while it's calibrated against more real
        # tickers before becoming primary.
        "gqv_fair_value": dcf.get("gqv_fair_value"),
        # `growth_engine` (Fase 1.5's shadow-mode preview panel) is no
        # longer exposed here either — Incremento 15: GrowthEnginePreviewPanel
        # was retired as redundant with nuvos_fair_value's own growth_factors.
        # `dcf["growth_engine"]`/growth_engine_result stay untouched
        # internally — they still feed the Assumptions Engine's
        # business_quality dimension (fundamental_analysis_service.py).
        "sector_model_note": data.get("sector_model_note"),
        # `fair_value_engine` (the rule-based justified-multiple model) is no
        # longer computed/exposed here either — Nuvos AI Fair Value Engine
        # redesign, Incremento 16: never shown as an independent method on
        # web, and its mobile-only card (FinalResultPanel) was retired in
        # the same increment. The module itself stays: its 6 adjustment
        # functions are a direct dependency of exit_multiple_engine.py
        # (Incremento 1) — see fair_value_engine.py's updated docstring.
        "industry_benchmarks": _asdict_or_none(industry_benchmarks),
        "quality_engine": quality_engine_result,
        # "Calidad de la valuación" card (Modelo Completo follow-up, see
        # /Users/diegoarria/.claude/plans/stateful-painting-flurry.md) —
        # both real, already computed elsewhere in this same request (beta
        # for CAPM WACC, years_available for confidence_meter_v3 above),
        # just not previously copied into this response dict.
        "years_available": data.get("data_years_available", 0),
        "beta": (dcf.get("wacc_details") or {}).get("beta"),
        "moat_engine": moat_engine_result,
        "conviction_engine": conviction_engine_result,
        "peer_comparison_engine": peer_comparison_result,
        "deterioration_engine": deterioration_result,
        "capital_allocation_engine": capital_allocation_result,
        "earnings_quality_engine": earnings_quality_result,
        "relative_valuation": relative_valuation,
        "historical_valuation": historical_valuation,
        # Real Finnhub analyst consensus price target — a genuinely
        # different reference point than the DCF (sell-side, largely
        # multiple/momentum-driven, not cash-flow-based), never blended
        # into it. Exposed for the "Otros puntos de referencia" section
        # of FairValueScenariosPanel (Incremento 17 — visual redesign).
        "analyst_price_target": data.get("analyst_target"),
        "summary": ai_result.get("summary", ""),
        "checklist": checklist,
        "liquidity_gate": data.get("liquidity_gate"),
        "generated_at": int(time.time()),
        # Internal bookkeeping field — not part of the documented response
        # shape, only read by quick_analysis() to decide whether this cache
        # entry is still valid (see _latest_reported_earnings_period).
        "_earnings_period": await asyncio.to_thread(_latest_reported_earnings_period, ticker),
    }
    return result


_FREE_VI_SEARCH_LIMIT = 3
_VI_SEARCH_WINDOW_HOURS = 24 * 7  # 1 week


async def _check_and_increment_vi_search_limit(user_id: str, profile) -> bool:
    """Free users get 3 Valor Intrínseco searches per rolling 7-day window
    (raised from 2 to 3, Diego, 2026-08-19: explicit revision of the Aug 16
    spec's original limit — "esas 3 búsquedas x semana"), on top of the
    always-free default Apple view (see `is_default_view` in
    quick_analysis, which skips this check entirely). Premium is
    unlimited — the caller checks _is_premium and skips this entirely for
    a Premium user. Same counter+window pattern as chat.py's
    msg_count/msg_window_start free-message limit.

    Diego, 2026-09-09: past the limit, this used to hard-block with a 429
    (nothing shown at all). Both quick_analysis and company_diagnostic
    already compute the real deterministic numbers at zero AI cost for
    free/guest users regardless of this counter (use_ai=is_premium, a
    SEPARATE gate) — so blocking the 4th+ search bought no real cost
    savings, just an empty page. Now returns whether this call is over
    the limit instead of raising; the caller still gets the full real
    result and blurs everything but name/logo/price client-side."""
    db = get_supabase()
    now = datetime.now(timezone.utc)
    window_start = None
    if profile.vi_search_window_start:
        try:
            window_start = datetime.fromisoformat(profile.vi_search_window_start.replace("Z", "+00:00"))
        except Exception:
            pass

    if window_start is None or (now - window_start) >= timedelta(hours=_VI_SEARCH_WINDOW_HOURS):
        await run_query(
            db.table("user_profiles").update({
                "vi_search_count": 1,
                "vi_search_window_start": now.isoformat(),
            }).eq("user_id", user_id)
        )
        return False

    if profile.vi_search_count >= _FREE_VI_SEARCH_LIMIT:
        return True

    await run_query(
        db.table("user_profiles").update({"vi_search_count": profile.vi_search_count + 1}).eq("user_id", user_id)
    )
    return False


def _vi_search_limit_already_exceeded(profile) -> bool:
    """Read-only twin of _check_and_increment_vi_search_limit — never
    increments. company_diagnostic (below) is called in parallel with
    quick_analysis for the same search action; quick_analysis is the one
    that actually counts it against the weekly allowance, so
    company_diagnostic must not double-charge the same search — it only
    asks "has this profile already used up this week's free searches",
    same window math, same limit, zero side effect.

    Diego, 2026-08-19: "vamos a asustar a todos los usuarios si no
    mostramos valor" — company_diagnostic (the real 4-pillar Ficha de
    Diagnóstico) used to be a flat Premium-only 403 for every free/guest
    request, showing nothing but an upsell card even on a search that was
    well within the free weekly allowance. Free and guest users now get
    the identical real diagnostic Premium sees, for their first
    _FREE_VI_SEARCH_LIMIT searches each week."""
    now = datetime.now(timezone.utc)
    window_start = None
    if profile.vi_search_window_start:
        try:
            window_start = datetime.fromisoformat(profile.vi_search_window_start.replace("Z", "+00:00"))
        except Exception:
            pass
    if window_start is None or (now - window_start) >= timedelta(hours=_VI_SEARCH_WINDOW_HOURS):
        return False
    return profile.vi_search_count >= _FREE_VI_SEARCH_LIMIT


# Guest (no account) equivalent of the counter above — same 3-per-7-days
# rule, but a guest has no user_profiles row to store it on, so it lives in
# the cache layer instead (Redis when configured, in-memory otherwise — see
# app/core/cache.py), keyed by a client-generated anonymous id that persists
# in the guest's browser (never a real identity, never tied to an account
# even if they later register). Diego, 2026-08-19: "quiero que los free y
# los usuarios sin cuenta puedan tener acceso a sus 3 búsquedas semanales
# en Oportunidades" — quick-analysis required a real session before this,
# so a true guest (no token at all) couldn't call it, period, no matter
# what the free-tier copy promised.
def _guest_vi_search_key(guest_id: str) -> str:
    return f"guest_vi_search:{guest_id}"


async def _check_and_increment_guest_vi_search_limit(guest_id: str) -> bool:
    """Returns whether this call is over the guest's weekly limit — see
    _check_and_increment_vi_search_limit's docstring (2026-09-09 change)
    for why this no longer raises."""
    now = datetime.now(timezone.utc)
    key = _guest_vi_search_key(guest_id)
    entry = cache_get(key)
    window_start = None
    if entry:
        try:
            window_start = datetime.fromisoformat(entry["window_start"])
        except Exception:
            window_start = None

    if window_start is None or (now - window_start) >= timedelta(hours=_VI_SEARCH_WINDOW_HOURS):
        cache_set(key, {"count": 1, "window_start": now.isoformat()}, ttl=_VI_SEARCH_WINDOW_HOURS * 3600)
        return False

    count = entry.get("count", 0) if entry else 0
    if count >= _FREE_VI_SEARCH_LIMIT:
        return True

    cache_set(key, {"count": count + 1, "window_start": window_start.isoformat()}, ttl=_VI_SEARCH_WINDOW_HOURS * 3600)
    return False


def _guest_vi_search_limit_already_exceeded(guest_id: str) -> bool:
    """Read-only twin of _check_and_increment_guest_vi_search_limit — see
    _vi_search_limit_already_exceeded's own comment for why company-
    diagnostic-public must never increment this counter itself."""
    entry = cache_get(_guest_vi_search_key(guest_id))
    if not entry:
        return False
    try:
        window_start = datetime.fromisoformat(entry["window_start"])
    except Exception:
        return False
    if (datetime.now(timezone.utc) - window_start) >= timedelta(hours=_VI_SEARCH_WINDOW_HOURS):
        return False
    return entry.get("count", 0) >= _FREE_VI_SEARCH_LIMIT


_DEFAULT_VI_TICKER = "AAPL"


@router.get("/quick-analysis")
@limiter.limit("30/minute")
async def quick_analysis(
    request: Request,
    query: str, lang: str | None = None, is_default_view: bool = False, user_id: str = Depends(get_current_user_id),
):
    """Ad-hoc single-ticker valuation search — the real DCF engine (same one
    behind Arthur and the undervalued screener) plus a SHORT narrative
    summary (see ai_service.generate_quick_valuation_summary), for any
    ticker/company name, not just the curated screener universe.

    The DCF+AI analysis is cached for up to 3 months per (ticker, lang) —
    this used to be fully live on every request (both the Claude call AND
    the FMP/Finnhub fetches behind get_fundamental_analysis re-ran every
    search), which meant a popular ticker got re-billed on every single
    search with no cost tracking at all. Fundamentals only meaningfully
    change once the company reports new earnings, so on every cache hit we
    cheaply check _latest_reported_earnings_period and recompute the whole
    analysis (numbers + AI text together, never just one or the other) the
    moment it changes — the 3-month TTL is just a safety-net ceiling, not
    the real trigger. The price/change_pct shown, however, is NEVER served
    stale: _with_live_price overlays a live (≤60s-old) quote on top of the
    cached analysis on every request, cache hit or not.

    `lang` is passed explicitly by the frontend (see /undervalued's
    docstring for why this is preferred over profile.preferred_language).

    Diego, 2026-09-09: past the free weekly search limit, this used to
    hard-block with a 429 and show nothing. Now it still returns the real
    result (`locked: true` added) — the frontend blurs everything but
    name/logo/price and shows an upgrade CTA over the rest, instead of
    the search just going nowhere."""
    from app.api.routes.chat import _is_premium
    profile = await _get_user_profile_safe(user_id)
    if profile is None:
        raise HTTPException(status_code=404, detail="Profile not found. Complete onboarding first.")
    # Free users get 3 searches per week as a taste of the real feature —
    # Premium is unlimited. Checked here (not a flat block) so the search
    # box itself is never fully behind a paywall. The screen's own default
    # AAPL view (`is_default_view`, set by the frontend only for the
    # auto-load on open, never for an explicit user search) is exempt from
    # this counter entirely — Diego: Apple must always open, no matter
    # what, same as web. Validated against the literal query (not the
    # resolved ticker) so a client can't fake `is_default_view=true` for an
    # arbitrary ticker to bypass the limit.
    is_premium = _is_premium(profile)
    locked = False
    if not is_premium:
        if not (is_default_view and query.strip().upper() == _DEFAULT_VI_TICKER):
            locked = await _check_and_increment_vi_search_limit(user_id, profile)

    if not query or not query.strip():
        raise HTTPException(status_code=400, detail="Escribe un ticker o nombre de empresa")

    if lang not in ("es", "en"):
        lang = getattr(profile, "preferred_language", None) or "es"

    ticker = await asyncio.to_thread(_resolve_quick_ticker, query)
    if not ticker:
        raise HTTPException(status_code=404, detail="No se pudo identificar esa empresa/ticker")

    result = await _quick_analysis_result(ticker, lang, use_ai=is_premium)
    if locked:
        result = {**result, "locked": True}
    _log_thesis_event(user_id, ticker, result)
    return result


async def _quick_analysis_result(ticker: str, lang: str, use_ai: bool = True) -> dict:
    """Cache-or-build core shared by the authenticated /quick-analysis
    above and the no-auth /quick-analysis/public below — same real numbers
    either way, the only difference between the two routes is how the
    caller is identified for the free-tier weekly counter. Applies
    _with_live_price() itself now (see below) and any user-specific side
    effect (_log_thesis_event) is still applied by the caller on top of
    what this returns.

    use_ai selects a SEPARATE cache entry (see _quick_analysis_cache_key's
    tier param) — free/guest (use_ai=False) never reads or writes the
    Premium entry's AI narrative, and vice versa, so a free search never
    "poisons" the cache with a template a Premium searcher of the same
    ticker would then see.

    2026-11-25 P0 latency fix (Fase 1, activación de las 53 empresas):
    this used to also call _latest_reported_earnings_period (a Finnhub
    round trip, up to 8s on its own 12h-cold cache) on EVERY cache hit —
    the exact same pattern already removed from company-diagnostic on
    2026-11-10 for causing 9-11s opens there. A cache hit now trusts its
    cached data unconditionally and returns immediately; new-earnings-
    report detection moved to the same scheduled sweep that already
    covers company-diagnostic (job_refresh_company_diagnostic_earnings_
    freshness in worker.py, extended below to also invalidate
    quick-analysis's own cache keys) — a new report still eventually
    triggers a rebuild, just off the interactive request's budget instead
    of on it.

    On a cache hit, the live-quote fetch is fired as its own task up
    front (independent of anything else) so it's usually already
    finished by the time it's awaited below."""
    tier = "premium" if use_ai else "free"
    cache_key = _quick_analysis_cache_key(ticker, lang, tier=tier)
    quote_task = asyncio.create_task(asyncio.to_thread(fh_quote, ticker))
    cached = cache_get(cache_key)
    if cached:
        return _apply_live_quote(cached, await quote_task)

    result = await _build_quick_analysis(ticker, lang, use_ai=use_ai)
    # Only successful, complete results are cached — never a 404/503, so a
    # transient provider hiccup doesn't get "stuck" wrong for 3 months.
    cache_set(cache_key, result, _QUICK_ANALYSIS_CACHE_TTL)
    return _apply_live_quote(result, await quote_task)


def _invalidate_public_quick_analysis_cache(ticker: str) -> None:
    """2026-11-25 (Fase 1, activación de las 53 empresas) — sibling of
    company_valuation_service's _invalidate_public_diagnostic_cache,
    for quick-analysis's own cache entries. Needed now that cache hits
    here no longer self-check earnings freshness inline (see
    _quick_analysis_result's docstring): the scheduled sweep that detects
    a new reported period calls this to clear just the affected ticker's
    4 keys, instead of nothing clearing them until the 3-month TTL ceiling."""
    from app.core.cache import cache_delete
    from app.services.company_valuation_service import normalize_ticker_symbol
    ticker = normalize_ticker_symbol(ticker)
    for lang in ("es", "en"):
        for tier in ("free", "premium"):
            try:
                cache_delete(_quick_analysis_cache_key(ticker, lang, tier=tier))
            except Exception as e:
                logger.warning("_invalidate_public_quick_analysis_cache(%s): cache_delete raised for lang=%s tier=%s: %s", ticker, lang, tier, e)


@router.get("/quick-analysis/public")
@limiter.limit("20/minute")
async def quick_analysis_public(
    request: Request, query: str, guest_id: str = Query(..., min_length=1),
    lang: str | None = None, is_default_view: bool = False,
):
    """No-auth counterpart of /quick-analysis for guests browsing without
    an account — Diego, 2026-08-19: "quiero que los free y los usuarios
    sin cuenta puedan tener acceso a sus 3 búsquedas semanales en
    Oportunidades." The authenticated route requires a real session, so a
    true guest (no token at all) couldn't call it before this, no matter
    what the free-tier copy on screen promised.

    Same real DCF engine, same cache, same 3-per-week rule as the
    authenticated route — just keyed by a client-generated anonymous
    `guest_id` (stored in the guest's own browser, never a real identity,
    never tied to an account even if they later register) instead of a
    Supabase user_id, since a guest has no user_profiles row to store a
    counter on (see _check_and_increment_guest_vi_search_limit). Skips
    _log_thesis_event — nothing to attribute a thesis-history entry to
    without a real account — and the company-diagnostic Premium upsell is
    untouched by this at all; this only unlocks the same quick valuation
    summary a free logged-in user already gets, not the Premium ficha."""
    guest_id = (guest_id or "").strip()
    locked = False
    if not (is_default_view and query.strip().upper() == _DEFAULT_VI_TICKER):
        locked = await _check_and_increment_guest_vi_search_limit(guest_id)

    if not query or not query.strip():
        raise HTTPException(status_code=400, detail="Escribe un ticker o nombre de empresa")

    if lang not in ("es", "en"):
        lang = "es"

    ticker = await asyncio.to_thread(_resolve_quick_ticker, query)
    if not ticker:
        raise HTTPException(status_code=404, detail="No se pudo identificar esa empresa/ticker")

    # Guests are never Premium — always the zero-token templated tier.
    result = await _quick_analysis_result(ticker, lang, use_ai=False)
    if locked:
        result = {**result, "locked": True}
    return result


_NIF_DASHBOARD_CACHE_TTL = _QUICK_ANALYSIS_CACHE_TTL  # same ceiling philosophy as quick-analysis


def _nif_dashboard_cache_key(ticker: str, lang: str) -> str:
    # v5 — same reason as _quick_analysis_cache_key's v9 bump: the Valuation
    # pillar/Confidence Score both derive from nuvos_fair_value, which Nuvos
    # Fair Value Engine V2 Phases 1-4 changed (real reclassifications from
    # Phase 1, new business_economics/uncertainty_profile/outlier_flags
    # fields from Phases 2-4).
    # v4 — same reason as _quick_analysis_cache_key's v6 bump: the Valuation
    # pillar/Confidence Score both derive from nuvos_fair_value, which the
    # avg_roic recency-weighting fix changed (sometimes from None to a real
    # value — a stale entry wouldn't just be a slightly-off number, it could
    # be a pillar with no data at all where one now exists).
    # v3 — same reason as _quick_analysis_cache_key's v4 bump: the "Modelo
    # Completo" changes touch the same nuvos_fair_value dict this dashboard
    # reads its Valuation pillar/Confidence Score from.
    # v2 — same reason as _quick_analysis_cache_key's v3 bump: the NIF
    # dashboard's Valuation pillar and Confidence Score both derive from
    # the DCF the Nuvos AI Fair Value Engine redesign rewrote end to end.
    # v6 — same reason as _quick_analysis_cache_key's v17 bump: the
    # Valuation pillar/Confidence Score both derive from nuvos_fair_value,
    # which the dual-track engine rewrite + sector fixes changed.
    return f"nif_dashboard:v6:{lang}:{ticker}"


@router.get("/nif-dashboard")
async def nif_dashboard(query: str, lang: str | None = None, user_id: str = Depends(get_current_user_id)):
    """Nuvos Investment Framework (NIF) — the 4-pillar (Business Quality,
    Financial Strength, Management Quality, Valuation) AI-driven dashboard
    for a single ticker. Separate endpoint from /quick-analysis on purpose:
    different cache lifetime/failure domain, and /quick-analysis's response
    shape is load-bearing for the manual Intrinsic Value Calculator, which
    must never change. The frontend calls both in parallel for the same
    search — a NIF failure must never affect the calculator, and vice versa.

    Premium-only in this first phase (unlike /quick-analysis, which gives
    free users one search/week) — this avoids the free-tier weekly search
    counter being decremented twice for what the user experiences as one
    search action."""
    from app.api.routes.chat import _is_premium
    profile = await _get_user_profile_safe(user_id)
    if profile is None:
        raise HTTPException(status_code=404, detail="Profile not found. Complete onboarding first.")
    if not _is_premium(profile):
        raise HTTPException(status_code=403, detail={
            "code": "premium_required",
            "message": "El análisis Nuvos Investment Framework es exclusivo para Premium.",
        })

    if not query or not query.strip():
        raise HTTPException(status_code=400, detail="Escribe un ticker o nombre de empresa")

    if lang not in ("es", "en"):
        lang = getattr(profile, "preferred_language", None) or "es"

    ticker = await asyncio.to_thread(_resolve_quick_ticker, query)
    if not ticker:
        raise HTTPException(status_code=404, detail="No se pudo identificar esa empresa/ticker")

    cache_key = _nif_dashboard_cache_key(ticker, lang)
    cached = cache_get(cache_key)
    if cached:
        current_period = await asyncio.to_thread(_latest_reported_earnings_period, ticker)
        cached_period = cached.get("_earnings_period")
        if not current_period or current_period == cached_period:
            return _with_live_price(cached, ticker)

    try:
        result = await nif_service.build_nif_dashboard(ticker, lang)
    except Exception as exc:
        logger.error("nif_dashboard(%s): build_nif_dashboard failed: %s", ticker, exc, exc_info=True)
        raise HTTPException(status_code=503, detail=f"No pudimos generar el análisis NIF de {ticker} en este momento. Intenta de nuevo en unos segundos.")
    if not result:
        raise HTTPException(status_code=404, detail=f"No hay suficientes datos financieros reales para analizar {ticker}")

    result["_earnings_period"] = await asyncio.to_thread(_latest_reported_earnings_period, ticker)
    cache_set(cache_key, result, _NIF_DASHBOARD_CACHE_TTL)
    return _with_live_price(result, ticker)


# Diego, 2026-09-23: "si ya anteriormente abriste Apple, Meta, Google o
# cualquier otra acción, pues déjala ya siempre abierta." A 90-day ceiling
# meant a ticker nobody viewed for 3 months got silently evicted from
# Redis — so the stale-cache fallback just below (which needs `cached` to
# still exist) had nothing left to fall back to, and a provider outage on
# that ticker's next view showed "no disponible" even though a perfectly
# real diagnostic had existed for it before. This is decoupled from
# _QUICK_ANALYSIS_CACHE_TTL (kept at 90 days — cheaper to rebuild, less
# reason to hoard) so this one specific safety net can be much longer
# without changing quick-analysis's own cache behavior. The real
# invalidation trigger stays exactly the same (a NEW reported earnings
# period, checked on every view) — this only controls how long a
# still-good diagnostic survives as a last-resort fallback once nobody's
# looked at it in a while; a long ceiling here costs storage, not correctness.
_COMPANY_DIAGNOSTIC_CACHE_TTL = 2 * 365 * 24 * 3600  # 2 years
# 2026-11-25 (Fase 1, activación de las 53 empresas) — see the cache-hit
# reconciliation block below for the full reasoning: bounds, rather than
# eliminates, the force_fresh Supabase identity check's staleness window.
_RECONCILE_MARKER_TTL = 60  # seconds

# 2026-10-27 (AXON backfill-pilot audit) — this cache's 2-year TTL means a
# diagnostic cached before the live-rebuild path started applying the
# reliability guard (build_company_diagnostic's `valuation.validationStatus`,
# company_diagnostic_service.py) could otherwise be served as "valid"
# forever without ever passing through the guard. Bumped whenever the
# diagnostic dict's SHAPE gains a new financial-status field that older
# cache entries structurally can't have — a mismatch below is treated as a
# cache miss (selective, lazy invalidation on next read; never a bulk
# Redis flush) rather than trusted as-is.
#
# 2026-11-24 — bumped 2->3: `financialTrends` (company_diagnostic_service.py,
# added 2026-11-15/16) was introduced as additive without bumping this
# constant, so pre-11-16 snapshots were being served as "fresh" despite
# genuinely lacking the field. This bump makes that gap a normal lazy,
# selective cache miss like any other schema change — not a bulk flush.
#
# 2026-11-24 — RENAMED from _DIAGNOSTIC_SCHEMA_VERSION (Diego, Nuvos Radar
# P1 D.1 follow-up): this constant governs ONLY the shape of the rendered
# diagnostic (narrative, badges, financialTrends, competitor/sector
# comparison formatting — everything company_diagnostic_service.py
# produces that is NOT the intrinsic value itself). It must NEVER be read
# as "is the persisted valuation itself stale" — that is a completely
# separate concern, already tracked independently via MODEL_VERSION /
# the `model_version` column (company_valuation_service.py, compared at
# get_pending_tickers and refresh_if_needed) and the row's own
# validation_status/computed_at. A mismatch here may only trigger a
# diagnostic-only refresh (see _diagnostic_only_refresh below) — it must
# NEVER by itself call persist_valuation / set_current_company_valuation,
# which is exactly the bug this rename and the guard below fix: a naive
# full rebuild triggered purely by a shape mismatch was silently
# recomputing AND republishing a fresh intrinsic value with live market
# inputs, with zero formula change, on every first visit after a
# shape-only bump. Diego: "no quiero desplegar ese comportamiento."
_DIAGNOSTIC_SHAPE_VERSION = 3

# Fields considered purely presentational/diagnostic: safe to refresh from
# a freshly-run live build WITHOUT touching the persisted valuation this
# ticker's company_valuations row carries. Reviewed one by one — a field
# only belongs here if it is never read from `dcf`/valuation.* and never
# feeds into intrinsic_value_usd, assumptions, methodology, model_version,
# validation_status, or any score/label derived from margin-of-safety.
# Adding a field here is a deliberate review decision, not a default.
_DIAGNOSTIC_ONLY_FIELDS = ("financialTrends",)

# 2026-10-27 P0 latency fix: a hard per-attempt cap on the live rebuild
# path (get_fundamental_analysis + build_company_diagnostic). Diego:
# "ninguna apertura de ficha debe depender de esperar un DCF, Yahoo o
# FMP" — confirmed live that an uncapped attempt can run for minutes
# under provider rate-limiting (DLR: 273s, ending in a client timeout,
# not a clean failure). This does NOT cancel the underlying thread (a
# sync call already in flight keeps running to completion in the
# background, same caveat as _PEER_ENRICHMENT_TIMEOUT_S below it) — it
# only stops THIS request from waiting past it, so the user always gets
# an answer (live, or a fallback) within a bounded time.
_LIVE_BUILD_TIMEOUT_S = 8.0

# 2026-12-29 Fase 5 (thread-pool isolation, Diego: "una solicitud
# financiera lenta o bloqueada nunca debe consumir indefinidamente
# recursos compartidos ni perjudicar la apertura de otras empresas").
#
# IMPORTANT — be precise about what this fixes and what it does not:
# `_LIVE_BUILD_TIMEOUT_S` above is a TIMEOUT, never real cancellation —
# `asyncio.wait_for` only stops THIS coroutine from waiting; the
# underlying synchronous call, once started on a worker thread, keeps
# running to completion regardless (confirmed: get_fundamental_analysis
# can block internally on _PEER_ENRICHMENT_POOL for up to
# _PEER_ENRICHMENT_TIMEOUT_S=12s, longer than this 8s cap). Before this
# pass, that worker thread came from `asyncio.to_thread`'s DEFAULT,
# process-wide executor — the SAME shared pool every other
# `asyncio.to_thread` call in the whole app uses (Supabase reads via
# run_query, fh_quote, _resolve_quick_ticker, ...). A burst of slow/
# abandoned live-build attempts could starve that shared pool, delaying
# completely unrelated requests (a different ticker's cache-hit, a
# Supabase read, an editorial fetch) behind threads that had already
# been given up on. Real cancellation would require running this work in
# an isolated OS process (so it can be killed outright) rather than a
# thread — evaluated and deliberately NOT done here: this call chain is
# fundamentally I/O-bound (HTTP calls to FMP/Yahoo/Finnhub wrapped in
# synchronous `requests` calls), so a dedicated, small, BOUNDED executor
# already captures nearly all of the real benefit (no shared-pool
# starvation, a hard cap on how many such threads can ever pile up
# concurrently) without the real engineering cost and operational risk
# of a subprocess pool (IPC serialization, lifecycle/zombie handling,
# cold-start overhead) — flagged here, not implemented, per Diego's
# instruction to stop and document rather than build it unauthorized.
#
# What this DOES fix: `get_fundamental_analysis`/`build_company_
# diagnostic` now run on this dedicated, bounded pool instead of the
# shared default one — at most `_FINANCIAL_POOL_MAX_WORKERS` such calls
# (abandoned or not) can ever be alive at once, and they can never delay
# any OTHER kind of request (a different ticker's cache hit, editorial
# content, Supabase reads) that still uses the default pool untouched.
_FINANCIAL_POOL_MAX_WORKERS = 6
_FINANCIAL_LIVE_BUILD_POOL = ThreadPoolExecutor(max_workers=_FINANCIAL_POOL_MAX_WORKERS, thread_name_prefix="fin-live-build")

# Admission control — the executor's own internal queue is UNBOUNDED by
# default (submit() always accepts and queues, no matter how backed up
# the pool is), which would just move the "unbounded growth" risk from
# threads to a queue of waiting callables. Gating acquisition through a
# semaphore sized to exactly match the pool's worker count means a
# request either gets a REAL worker immediately (or within the short
# grace window below) or is told the pool is saturated and falls back —
# it can never simply pile up waiting.
_FINANCIAL_LIVE_BUILD_ADMISSION = asyncio.Semaphore(_FINANCIAL_POOL_MAX_WORKERS)
# How long a request will wait for a free slot before giving up and
# falling back to the persisted/degraded path — short and bounded, and
# well inside `_LIVE_BUILD_TIMEOUT_S`'s own budget, so a saturated pool
# fails fast instead of eating most of the user's wait just queuing.
_FINANCIAL_POOL_ADMISSION_WAIT_S = 1.0


class _FinancialPoolSaturated(Exception):
    """Every dedicated financial-live-build worker is occupied (including
    any abandoned-but-still-running ones) and no slot freed up within
    `_FINANCIAL_POOL_ADMISSION_WAIT_S`. Callers must treat this exactly
    like a live-build failure — fall through to the persisted/degraded
    fallback — never wait indefinitely for a slot."""


def _submit_to_financial_pool(fn, *args):
    """Submits to the dedicated pool and returns an awaitable. The
    admission semaphore slot acquired by the caller is released ONLY
    when the real underlying thread finishes (via this concurrent.futures
    Future's own done-callback) — never when the awaiting coroutine
    above is merely cancelled/abandoned by `_LIVE_BUILD_TIMEOUT_S`. That
    distinction is the whole point: the semaphore must track real,
    currently-running threads, not "requests someone is still waiting
    on," or an abandoned thread would silently free up a slot it's still
    physically occupying, defeating the bound entirely."""
    loop = asyncio.get_running_loop()
    cf_future = _FINANCIAL_LIVE_BUILD_POOL.submit(fn, *args)

    def _release_on_thread_done(_f: object) -> None:
        # Fires on the WORKER thread, not the event-loop thread —
        # asyncio.Semaphore.release() is not thread-safe to call directly
        # from here.
        try:
            loop.call_soon_threadsafe(_FINANCIAL_LIVE_BUILD_ADMISSION.release)
        except RuntimeError:
            pass  # event loop already closed (shutdown) — nothing to release into

    cf_future.add_done_callback(_release_on_thread_done)
    return asyncio.wrap_future(cf_future, loop=loop)


async def _run_in_financial_pool(fn, *args):
    """The one chokepoint `_attempt_build` uses instead of a bare
    `asyncio.to_thread` for either of the two live-rebuild calls."""
    try:
        await asyncio.wait_for(_FINANCIAL_LIVE_BUILD_ADMISSION.acquire(), timeout=_FINANCIAL_POOL_ADMISSION_WAIT_S)
    except asyncio.TimeoutError:
        raise _FinancialPoolSaturated()
    return await _submit_to_financial_pool(fn, *args)

# 2026-12-08 Fase 2 (Quality Week audit, Grupo B — latency for
# `insufficient_data` tickers without a presentable snapshot, e.g. LRCX/BA/
# DOW/MRNA/ROK/SPG/OTIS confirmed live paying 3-8s on every single open).
# Root cause: `_diagnostic_only_refresh`'s no-presentable-snapshot branch
# used to call `_rebuild_and_merge` (a full live rebuild, capped at
# `_LIVE_BUILD_TIMEOUT_S`) INLINE on every request before falling back to
# `_degraded_diagnostic` — even though the persisted `validation_status`
# already tells us, from a durable, authoritative source, that this ticker
# has no computable valuation right now. This bounds how often the
# background `persist_financial_trends_only` refresh (see that branch) is
# allowed to fire per ticker — reusing it as BOTH a dedup lock (so a burst
# of concurrent visitors to the same cold ticker never launches more than
# one background refresh) and a cooldown (the lock is deliberately left to
# expire on its own TTL rather than released the moment the refresh
# finishes, so a popular `insufficient_data` ticker doesn't re-trigger a
# provider call on every visit either).
_INSUFFICIENT_DATA_BG_REFRESH_COOLDOWN_S = 600  # 10 minutes

# 2026-12-09 Fase 2, Opción A — selective recovery cooldown for the 5
# explicitly-authorized tickers (SELECTIVE_RECOVERY_TICKERS, company_
# valuation_service.py). Deliberately much longer than the financialTrends
# cooldown above: this path pays for a FULL get_fundamental_analysis call,
# the same cost class as the live-rebuild path this whole fix exists to
# avoid paying on every request — 24h keeps it rare even for popular
# tickers, per Diego's explicit "cooldown de 24 horas por ticker".
_SELECTIVE_RECOVERY_COOLDOWN_S = 24 * 3600


def _company_diagnostic_cache_key(ticker: str, lang: str, tier: str = "free") -> str:
    # tier: same free/premium split as _quick_analysis_cache_key — "free"
    # (default, unsuffixed) never touches Claude and holds a templated
    # oneLinerPitch with investmentThesis/noiseVsReality/actionPlan all
    # None; "premium" is the separate entry with the real AI narrative.
    suffix = ":premium" if tier == "premium" else ""
    # v6 — bumped because `company_diagnostic_service.py` (scoreLabel,
    # badges, moatPoints, competitor comparison rows/conclusion,
    # financialHealth "N/D" fallbacks) and `moat_engine.py`'s MoatFactor
    # reasons were previously Spanish-only regardless of `lang` — English
    # requests cached under v5 have Spanish text baked in. A v5 entry
    # predates the real per-lang templated strings.
    # v5 — bumped for methodology audit round 5 — mandatory per-share Fair
    # Value Engine (see /Users/diegoarria/.claude/plans/cosmic-munching-
    # crown.md): GQV's growth-evidence hierarchy has a new top-priority
    # per-share-compounded tier, and the legacy DCF/Reverse DCF now use a
    # real per-year shrinking share count. A v4 entry predates this.
    # v4 — bumped for methodology audit round 3 (see /Users/diegoarria/
    # .claude/plans/cosmic-munching-crown.md): ROIC operating-invested-
    # capital fallback + roicAdjustedForBuybacks flag, AI narrative now
    # cites the real GQV-first fair value, and new internal _epsGaap/
    # _epsNormalized fields power the cache-hit live-price overlay.
    # v3 — bumped for methodology audit round 2 (see /Users/diegoarria/
    # .claude/plans/cosmic-munching-crown.md): net cash now includes Long
    # Term Investments, plus new peForward/peNormalized valuation fields.
    # v2 — bumped for the FCF maintenance/growth-CapEx normalization fix
    # (see /Users/diegoarria/.claude/plans/cosmic-munching-crown.md,
    # methodology audit) — this endpoint's valuation fields derive from the
    # same gqv_fair_value output that changed. A v1 entry predates the fix.
    # v7 — bumped 2026-08-19: same shares_outstanding fix as
    # _quick_analysis_cache_key's v14 bump (dual-class tickers like BRK.B
    # had a ~1500x-inflated fair value).
    # v8 — bumped 2026-08-19: new `sectorModelNote` field, surfacing the
    # financial-sector `valuation_sanity_warning` (was computed but
    # discarded before — confirmed live for BRK.B) to this, the only
    # currently-active diagnostic UI.
    # v9 — bumped 2026-08-19: same pe_on_normalized_eps fix as
    # _quick_analysis_cache_key's v16 bump — a v8 entry for a financial-
    # sector ticker with no GAAP/forward P/E is a cached 404 (build_
    # company_diagnostic returned None), not a cached success, so this
    # doesn't even need a special "was it a null result" check — a stale
    # None simply gets recomputed for real once this key changes.
    # v10 — bumped 2026-09-06, same reason as _quick_analysis_cache_key's
    # v17 bump: dual-track engine became primary + ~10 sector fixes, plus
    # this endpoint's response shape gained classification/fairPeBreakdown/
    # scenarioBreakdown/priceHistoryContext/fairValueChart/analystTarget —
    # fields a v9 entry doesn't have at all. Without this bump the new
    # tabbed diagnostic UI reads undefined/null for all of them off stale
    # cache for up to 90 more days.
    return f"company_diagnostic:v10:{lang}:{ticker}{suffix}"


def _universe_identity(ticker: str) -> tuple[str, str]:
    """(companyName, sector) from the real curated UNIVERSE list — free,
    in-memory, no network call. Falls back to the bare ticker/empty string
    for a ticker outside the curated list (never fabricated)."""
    row = next((u for u in UNIVERSE if u["ticker"] == ticker), None)
    return (row["name"], row["sector"]) if row else (ticker, "")


async def _degraded_diagnostic(ticker: str, lang: str, persisted: dict | None) -> dict:
    """2026-10-20: the live rebuild AND the Redis stale-cache fallback both
    came up empty for `ticker` — before giving up with a 404, check the
    durable company_valuations table (Supabase, migrations/114). Diego:
    "si falla un proveedor, conservar y mostrar la última valoración
    válida, con su fecha real" / "si nunca se ha podido calcular... mostrar
    un estado de no disponibilidad sin inventar números, puntajes ni
    escenarios." Returns a `CompanyDiagnosticData`-shaped dict either way —
    `dataAvailability` tells the frontend which of the two it got (see
    CompanyDiagnosticCard.tsx's own early-return branches for each)."""
    from app.services.valuation.numeric_helpers import calc_margin_of_safety, calc_upside_potential_pct
    from app.services.company_valuation_service import SELECTIVE_RECOVERY_SAFE_FIELDS

    company_name, sector = _universe_identity(ticker)
    _status = (persisted or {}).get("validation_status")
    # 2026-10-27: `under_review` is a REAL completed computation (migration
    # 116) — same as `valid` for "do we have something to show", just not
    # presentable as a trustworthy number. Previously this only recognized
    # `valid`, so a persisted under_review row (e.g. AXON) without a
    # matching full snapshot silently degraded to generic 'unavailable'
    # instead of carrying its real reviewReason through.
    is_presentable = _status in ("valid", "under_review")
    is_valid = _status == "valid"

    # migration 117: a full rendered snapshot (score, competitor/sector
    # comparison, fair-PE breakdown, narrative — everything a live build
    # produces) beats the cut-down reconstruction below whenever one
    # exists and matches the current frontend contract. An old-schema or
    # missing snapshot (every row before 2026-10-29, or any row only ever
    # written by the backfill job rather than a real user visit) falls
    # through to the pre-existing behavior unchanged.
    snapshot = persisted.get("diagnostic_snapshot") if persisted else None
    if snapshot and persisted.get("snapshot_schema_version") == _DIAGNOSTIC_SHAPE_VERSION:
        try:
            quote = await asyncio.to_thread(fh_quote, ticker)
        except Exception:
            quote = None
        result = _apply_live_quote_diagnostic(snapshot, quote, lang)
        result["valuationAsOf"] = persisted.get("computed_at")
        result["validationStatus"] = persisted.get("validation_status")
        result["reviewReason"] = persisted.get("error_detail")
        return result

    # 2026-11-24 (diagnostic-only financialTrends persistence): this cut-down
    # reconstruction used to ignore `diagnostic_snapshot` entirely whenever
    # the row wasn't an exact `_DIAGNOSTIC_SHAPE_VERSION` match (the branch
    # above). But financialTrends can be persisted independently of the
    # whole-snapshot shape version (company_valuation_service.py's
    # persist_financial_trends_only deliberately never bumps schema_version,
    # to avoid claiming full v3 compliance it hasn't verified) — so read it
    # straight from whatever snapshot is on file, regardless of version.
    # Purely additive: never affects dataAvailability/validationStatus/
    # reviewReason or any economic field below.
    _financial_trends = ((persisted or {}).get("diagnostic_snapshot") or {}).get("financialTrends")

    base = {
        "ticker": ticker, "companyName": company_name, "sector": sector, "exchange": "",
        "score": None, "scoreLabel": None, "pillarScores": None, "badges": None,
        "oneLinerPitch": None, "investmentThesis": None, "revenueBreakdown": None,
        "moatPoints": None, "competitorComparison": None, "sectorComparison": None,
        "financialHealth": None, "roicAdjustedForBuybacks": None, "sectorModelNote": None,
        "noiseVsReality": None, "actionPlan": None, "_earnings_period": None,
        "financialTrends": _financial_trends,
    }

    # 2026-12-09 Fase 2 (Opción A, selective-recovery audit — Diego: "si el
    # endpoint actualmente descarta los snapshots parciales, identifica el
    # ajuste mínimo necesario"). Before this, `base` above only ever pulled
    # `financialTrends` out of a partial snapshot — `rebuild_diagnostic_
    # snapshot_fields_only` (company_valuation_service.py) can also persist
    # `revenueBreakdown`/`financialHealth`/`roicAdjustedForBuybacks`
    # (SELECTIVE_RECOVERY_SAFE_FIELDS, the SAME allow-list that function
    # writes from), and without this they'd silently never reach the
    # 'unavailable' response below even once recovered. Reusing that exact
    # constant (not a second, possibly-drifting list here) means a field
    # can only ever surface through this honest path if it was ALSO
    # explicitly authorized on the write side — no new field can leak
    # through just by being added to one list and not the other. Every
    # field it can ever contain was independently verified (see that
    # constant's own comment) to never carry a score/valuation/
    # recommendation — this never adds a NEW way to leak one.
    _snapshot_for_safe_fields = (persisted or {}).get("diagnostic_snapshot") or {}
    for _field in SELECTIVE_RECOVERY_SAFE_FIELDS:
        if _field in _snapshot_for_safe_fields and _snapshot_for_safe_fields[_field] is not None:
            base[_field] = _snapshot_for_safe_fields[_field]

    if not is_presentable:
        logger.warning(
            "company_diagnostic(%s): no live data and no persisted valuation — showing 'unavailable' state, not 404",
            ticker,
        )
        return {**base, "dataAvailability": "unavailable", "valuation": None}

    # A live quote is cheap (one Finnhub call) and a genuinely different
    # provider than whatever just failed (FMP/Fiscal.ai/yfinance) — worth
    # trying even here, same discipline as the stale-cache fallback above.
    try:
        quote = await asyncio.to_thread(fh_quote, ticker)
    except Exception:
        quote = None
    current_price = (quote or {}).get("price")
    base_fv = persisted.get("intrinsic_value_usd")
    assumptions = persisted.get("assumptions") or {}

    logger.warning(
        "company_diagnostic(%s): no live data — falling back to persisted valuation from %s",
        ticker, persisted.get("computed_at"),
    )
    return {
        **base,
        "dataAvailability": "valuation_only",
        "valuationAsOf": persisted.get("computed_at"),
        "valuation": {
            "currentPrice": current_price,
            # 2026-12-09 (Diego: "quiero que los precios... muestren su
            # movimiento constante del día") — same `quote` already
            # fetched for `current_price` above, just never carried
            # through to this degraded shape before.
            "currentPriceChange": (quote or {}).get("change"),
            "currentPriceChangePercent": (quote or {}).get("change_pct"),
            "conservative": assumptions.get("bear"),
            "baseFairValue": base_fv,
            "optimistic": assumptions.get("bull"),
            "marginOfSafetyPercent": calc_margin_of_safety(base_fv, current_price) if current_price else None,
            "upsidePotentialPercent": calc_upside_potential_pct(base_fv, current_price) if current_price else None,
            "validationStatus": _status,
            "reviewReason": persisted.get("error_detail") or (persisted.get("assumptions") or {}).get("under_review_reason"),
            "peCurrent": None, "peHistoricalAvg": None, "evFcf": None,
            "fcfAssumptions": assumptions.get("fcf_assumptions"), "waccDetails": None,
            "analystTarget": None, "priceHistoryContext": None, "fairValueChart": None,
            "peForward": None, "peNormalized": None, "fairPeBreakdown": None,
            "classification": None, "scenarioBreakdown": None, "sensitivityGrid": None,
            "shadowDualTrack": None,
        },
    }


async def _company_diagnostic_result(query: str, lang: str | None, user_id: str | None, use_ai: bool = True) -> dict:
    """Shared core for company_diagnostic (authenticated) and
    company_diagnostic_public (guest) — identical real data for both, only
    the caller's weekly-allowance check and thesis-logging differ.

    use_ai=False (free/guest tier) skips generate_company_diagnostic_
    narrative entirely — zero tokens, even for a ticker never diagnosed
    before — and uses a separate cache entry (see _company_diagnostic_
    cache_key's tier param) so a free search never caches over a Premium
    searcher's real narrative for the same ticker, or vice versa."""
    if not query or not query.strip():
        raise HTTPException(status_code=400, detail="Escribe un ticker o nombre de empresa")

    if lang not in ("es", "en"):
        lang = lang or "es"

    ticker = await asyncio.to_thread(_resolve_quick_ticker, query)
    if not ticker:
        raise HTTPException(status_code=404, detail="No se pudo identificar esa empresa/ticker")
    from app.services.company_valuation_service import normalize_ticker_symbol
    ticker = normalize_ticker_symbol(ticker)

    # Nuvos ETF Phase 0 (2026-11): checked here, before any cache/persisted
    # lookup or rebuild attempt, so an ETF ticker gets one clean, explicit
    # response instead of silently flowing into build_company_diagnostic
    # (which expects an equity-shaped fundamental-analysis dict) and
    # degrading into the generic "valoración no disponible" fallback —
    # same safe outcome either way, but this is the honest one.
    from app.services.asset_classification import classify_asset, ETF, ETF_NOTICE_ES
    if classify_asset(ticker) == ETF:
        raise HTTPException(status_code=422, detail={"is_etf": True, "ticker": ticker, "message": ETF_NOTICE_ES.format(ticker=ticker)})

    tier = "premium" if use_ai else "free"
    cache_key = _company_diagnostic_cache_key(ticker, lang, tier=tier)
    # Fired concurrently with the earnings-freshness check below (previously
    # sequential — two Finnhub round trips back to back on every cache hit)
    # — Diego, 2026-09-07: sub-1s cache-hit loads.
    quote_task = asyncio.create_task(asyncio.to_thread(fh_quote, ticker))
    cached = cache_get(cache_key)
    if cached and cached.get("_schema_version") != _DIAGNOSTIC_SHAPE_VERSION:
        logger.info("company_diagnostic(%s): cached entry predates shape v%s — treating as miss", ticker, _DIAGNOSTIC_SHAPE_VERSION)
        cached = None
    # 2026-11-25 (Fase 1, activación de las 53 empresas): the force_fresh
    # Supabase reconciliation below is a real, correct fix for the
    # 2026-11-24 divergence incident, but paying its round trip on EVERY
    # single cache hit — even the 50th hit on the same hot ticker within
    # the same second — is real added latency the original incident never
    # required (that bug was about an entry going UNCHECKED forever, not
    # about needing a check on every individual request). This short-TTL
    # marker bounds staleness instead of eliminating the check: once a
    # cache_key has been reconciled against Supabase, repeated hits skip
    # the round trip for _RECONCILE_MARKER_TTL seconds rather than forever.
    # This does NOT reopen the original hole: a real publish still deletes
    # this cache_key outright (_invalidate_public_diagnostic_cache), which
    # forces a cache MISS — not a hit — on the next request regardless of
    # this marker, so the only case this marker actually widens is the
    # narrower divergence case (a write that reached Redis without its
    # Supabase write-through confirming), whose exposure window changes
    # from "until someone happens to force_fresh-check it" (unbounded pre-
    # 2026-11-24) to "at most _RECONCILE_MARKER_TTL seconds" — a real,
    # explicit trade-off, not a silent one; flagged for Diego's review
    # before this ships.
    reconcile_marker_key = f"company_diagnostic_reconciled:v1:{cache_key}"
    if cached and cache_get(reconcile_marker_key):
        pass  # reconciled recently enough — skip straight to serving it below
    elif cached:
        # 2026-11-24 P0 (Redis/Supabase divergence incident, AAPL) —
        # REPLACES the old 2026-10-30 `_valuation_computed_at` wall-clock
        # backstop entirely: that check only compared WRITE ORDER
        # ("is Supabase's computed_at newer than my own stamp"), which a
        # live rebuild that wrote to Redis but whose own Supabase write-
        # through then failed/was skipped would still pass — its own
        # stamp is newer than Supabase's last real publish by construction,
        # even though its numbers never got confirmed. It also silently
        # "trusted forever" any entry with no stamp at all — confirmed
        # live as the actual cause: AAPL's 4 stale Redis keys had none.
        # Diego: "no utilices únicamente timestamps para garantizar
        # identidad" — this now checks IDENTITY (the persisted row's own
        # `id`) on every hit, via `force_fresh=True` so this decision
        # never itself depends on `get_persisted_valuation`'s own 1h
        # read-through cache lagging a just-confirmed write.
        try:
            from app.services.company_valuation_service import get_persisted_valuation as _get_pv
            _authoritative = await _get_pv(ticker, force_fresh=True)
        except Exception:
            # 2026-11-24 hardening pass (Diego: "no se convierta una caída
            # de Supabase en una publicación silenciosa de números
            # antiguos"). The ORIGINAL behavior here (`_authoritative =
            # None`, falling through to `_apply_authoritative_valuation_
            # diagnostic`'s own no-op-on-None branch) looked safe but
            # wasn't: it returned the cached entry's financial fields
            # completely UNVERIFIED, indistinguishable from a normal,
            # successfully-reconciled response. During an actual Supabase
            # outage that's exactly the original incident's failure mode,
            # just newly scoped to "only while Supabase is down" instead of
            # happening unconditionally. Now explicitly blanks every
            # valuation-dependent field and marks `valuationVerified:
            # False` instead of ever presenting an unverified number as
            # current — non-numeric/educational content is untouched (see
            # the function's own docstring) and still renders normally.
            logger.exception("company_diagnostic(%s): authoritative-valuation reconciliation read failed — blanking unverified financial fields rather than serving them", ticker)
            cached = _blank_unverified_valuation_diagnostic(cached, lang, reason="supabase_unreachable")
        else:
            if not _authoritative or not _authoritative.get("id"):
                # 2026-11-24 follow-up fix (adversarial audit finding,
                # critical): `get_persisted_valuation` returning None/no-id
                # WITHOUT raising — e.g. this ticker was never actually
                # persisted, or (per Diego) a `_source_valuation_id` this
                # cache entry previously carried no longer has a vigente
                # row at all — is NOT "nothing to check, trust the cache".
                # The except-branch above only ever covered a Supabase
                # EXCEPTION; this covers Supabase answering normally with
                # "no vigente row", which the ORIGINAL code let fall
                # through `_apply_authoritative_valuation_diagnostic`'s own
                # no-op-on-None guard — serving every pre-this-fix Redis
                # entry (i.e. every entry already in production today)
                # completely unverified, forever, for exactly the tickers
                # this whole hardening pass exists to protect. Same
                # fail-closed treatment as a real outage, distinct reason
                # code so the two causes stay distinguishable.
                logger.warning("company_diagnostic(%s): reconciliation found no vigente valuation (was _source_valuation_id=%s) — blanking unverified financial fields rather than serving them", ticker, cached.get("_source_valuation_id"))
                cached = _blank_unverified_valuation_diagnostic(cached, lang, reason="no_persisted_valuation")
            elif cached.get("dataAvailability") == "unavailable" and _authoritative.get("validation_status") in ("valid", "under_review"):
                # 2026-12-07 P0 (Quality Week audit — AAPL/MSFT/MCD and 25
                # other tickers): this Redis entry predates the ticker ever
                # having a presentable valuation at all (cached while it
                # was genuinely `unavailable` — score/pillarScores/badges/
                # moatPoints/valuation all None by construction). The
                # `_apply_authoritative_valuation_diagnostic` branch below
                # only PATCHES an EXISTING presentable shape (it requires
                # `pillarScores` to already be a non-empty dict before it
                # will touch score/scoreLabel/badges at all, and never
                # touches `dataAvailability` itself) — on a cached-as-
                # unavailable entry it is structurally a no-op on every
                # field that matters, so the ticker kept showing
                # "unavailable" for weeks after a real, current valuation
                # was persisted. There is nothing to patch here; the only
                # correct fix is to throw the stale shape away and rebuild
                # the full presentable response from the now-authoritative
                # persisted row, the same way a cache MISS already would.
                logger.warning(
                    "company_diagnostic(%s): cached entry was 'unavailable' but a presentable valuation (status=%s) now exists — discarding the stale shape and rebuilding from the persisted row instead of patching it",
                    ticker, _authoritative.get("validation_status"),
                )
                cached = await _degraded_diagnostic(ticker, lang, _authoritative)
                cache_set_if_newer(cache_key, cached, _COMPANY_DIAGNOSTIC_CACHE_TTL, version=str(_authoritative.get("computed_at") or ""))
                cache_set(reconcile_marker_key, True, _RECONCILE_MARKER_TTL)
            else:
                previously_verified_id = cached.get("_source_valuation_id")
                cached = _apply_authoritative_valuation_diagnostic(cached, _authoritative, lang)
                # 2026-11-24 hardening pass, requirement 4 (self-correction):
                # a mismatch just got fixed in THIS response — persist that fix
                # back to Redis so the NEXT visit doesn't have to pay for the
                # same force_fresh Supabase round trip again. `cache_set_if_
                # newer` (not plain `cache_set`) so a slower concurrent
                # self-heal can never clobber a newer publish that landed in
                # between (requirement 3) — version is the AUTHORITATIVE row's
                # own `computed_at`, never wall-clock, so it's comparable
                # across processes regardless of clock skew between them.
                if _authoritative["id"] != previously_verified_id:
                    cache_set_if_newer(cache_key, cached, _COMPANY_DIAGNOSTIC_CACHE_TTL, version=str(_authoritative.get("computed_at") or ""))
                # Reconciled successfully (matched or just self-corrected)
                # — mark it so the next hits within the window skip the
                # round trip. Deliberately NOT set on the two fail-closed
                # branches above (Supabase unreachable / no vigente row):
                # those cases should keep retrying on every hit, not get
                # "stuck" skipping the check while blanked.
                cache_set(reconcile_marker_key, True, _RECONCILE_MARKER_TTL)
    if cached:
        # 2026-11-10 P0 latency fix: this used to call
        # _latest_reported_earnings_period (a Finnhub round trip, up to 8s
        # on a cold 12h cache) on EVERY cache hit — confirmed live as a
        # direct contributor to several fichas' 9-11s opens despite having
        # a perfectly good, current cached diagnostic. A cache hit now
        # trusts its cached data unconditionally and returns immediately;
        # new-earnings-report detection moved to a scheduled sweep
        # (job_refresh_company_diagnostic_earnings_freshness in worker.py),
        # which invalidates just the affected ticker's cache keys ahead of
        # the next real visit — same end result (a new report eventually
        # triggers a rebuild), just off the interactive request's budget.
        # The publish-time invalidation (_invalidate_public_diagnostic_cache,
        # 2026-10-30) and the _valuation_computed_at reconciliation check
        # above remain fully in effect — this only removes the Finnhub
        # earnings-period poll, not either staleness mechanism.
        #
        # 2026-10-28 P0: fh_quote has no top-level try/except of its own —
        # awaiting this task directly re-raised whatever it threw straight
        # past every fallback, killing an otherwise-healthy cache-hit
        # request with a generic 500. _apply_live_quote already degrades
        # cleanly to the cached price when given None.
        try:
            live_quote = await quote_task
        except Exception:
            logger.exception("company_diagnostic(%s): fh_quote (cache-hit quote refresh) raised", ticker)
            live_quote = None
        return _apply_live_quote_diagnostic(cached, live_quote, lang)
    # Falling through to a rebuild below (cache miss, or stale earnings
    # period) — the fresh build already fetches a near-live price of its
    # own (get_fundamental_analysis), so this speculative quote fetch turns
    # out to be unneeded; cancel it rather than leaving it to finish unused.
    quote_task.cancel()

    from app.services.fundamental_analysis_service import get_fundamental_analysis
    from app.services.company_diagnostic_service import build_company_diagnostic
    from app.services.ai_service import generate_company_diagnostic_narrative
    from app.services.company_valuation_service import get_persisted_valuation

    # Diego, 2026-10-21: checked BEFORE attempting a live build — cheap
    # (Redis-fast-pathed) and lets a valid, current persisted valuation
    # short-circuit the retry+sleep below instead of only being consulted
    # after BOTH live attempts already failed. Confirmed live that AMZN
    # had a perfectly good persisted valuation the whole time the user saw
    # "no disponible" — the two live attempts (plus the 2.5s backoff
    # between them) pushed this endpoint's total latency past what a
    # client/proxy will wait for, so the request never lived long enough
    # to reach the persisted-fallback code that WOULD have served it.
    # Still attempts a real live build first (full diagnostic — score,
    # narrative, competitor comparison — is strictly better than
    # valuation-only when it works), just no longer wastes a second
    # attempt once we already have something real to fall back to.
    persisted = await get_persisted_valuation(ticker)
    # 2026-10-27 P0 latency fix: ANY current persisted row — not only
    # `valid` — means this ticker already has a real, recent answer to
    # "can we value this." Confirmed live: DLR (REIT, `insufficient_data`
    # from the backfill) fell through this check into a full live retry on
    # every single open, and that retry's own peer-enrichment step shares
    # an 8-worker pool with the backfill job — during a backfill batch,
    # abandoned-but-still-running enrichment threads from OTHER tickers
    # can occupy every worker, so a live request's nominal 12s enrichment
    # budget (_PEER_ENRICHMENT_TIMEOUT_S) can't even start until a worker
    # frees up. Retrying a ticker we already know lacks a defensible
    # valuation just pays that risk twice for zero benefit.
    has_persisted_fallback = bool(persisted)

    # 2026-11-10 P0 structural latency fix: when a full, current-schema
    # diagnostic snapshot is already on hand, serve it immediately instead
    # of attempting a live rebuild first. Previously `_attempt_build()` ran
    # unconditionally even when a perfectly usable snapshot already existed
    # — confirmed live (CHTR, KO) that under Yahoo's current rate-limiting
    # episode on `earningsTrend`, the live attempt reliably burns the full
    # `_LIVE_BUILD_TIMEOUT_S` (peer-dependent enrichment fans this exact
    # Yahoo call out across ~10 peers, each independently rate-limited and
    # each paying up to its own ANALYST_ESTIMATES_TIMEOUT_S budget) before
    # falling back to this SAME snapshot anyway — paying ~9s on every
    # single request, forever, because a timed-out attempt never reaches
    # the cache_set below, so it can never converge to a fast cache hit
    # either. Verified directly against Supabase/Redis: both CHTR and KO
    # have a valid, current-schema diagnostic_snapshot and ZERO Redis
    # cache entry — every open was paying the full penalty for nothing.
    # Scoped narrowly to the "a good snapshot already exists" case only —
    # a ticker with no snapshot yet (first-ever visit, not yet covered by
    # the backfill) still attempts a live build below exactly as before,
    # since there's nothing better to fall back to. Freshness beyond this
    # snapshot is handled out-of-band (the scheduled backfill/recompute,
    # the publish-time cache invalidation, and — once enabled — the
    # earnings-freshness sweep), not by retrying a live build on every
    # interactive open.
    _usable_snapshot = (
        persisted.get("diagnostic_snapshot")
        if persisted and persisted.get("snapshot_schema_version") == _DIAGNOSTIC_SHAPE_VERSION
        else None
    )
    if _usable_snapshot:
        logger.info(
            "company_diagnostic(%s): usable full snapshot on hand (computed_at=%s) — serving it directly, skipping live rebuild",
            ticker, persisted.get("computed_at"),
        )
        return await _degraded_diagnostic(ticker, lang, persisted)

    async def _attempt_build() -> tuple[dict | None, dict | None]:
        try:
            d = await asyncio.wait_for(_run_in_financial_pool(get_fundamental_analysis, ticker), timeout=_LIVE_BUILD_TIMEOUT_S)
        except _FinancialPoolSaturated:
            # 2026-12-29 Fase 5: every dedicated financial-live-build
            # worker is busy (including any abandoned-but-still-running
            # ones) — never queue behind them. Same fallback as a real
            # timeout/failure: the persisted/degraded path below still
            # gives this request a real answer.
            logger.warning("company_diagnostic(%s): financial live-build pool saturated — skipping live rebuild, falling back", ticker)
            return None, None
        except asyncio.TimeoutError:
            logger.warning("company_diagnostic(%s): get_fundamental_analysis exceeded %ss hard cap — abandoning this attempt", ticker, _LIVE_BUILD_TIMEOUT_S)
            return None, None
        except Exception:
            # 2026-10-28 P0 hotfix: confirmed live (production, intermittent
            # under concurrent load — a 10-request burst against
            # AAPL/MSFT/GOOGL/TSLA/JPM/V/HD got a ~50% hit rate of a fast
            # <1s generic 500) that this call was the ONLY unguarded step
            # in the whole live-rebuild path — unlike build_company_
            # diagnostic right below, which already had a try/except.
            # Whatever raises here must degrade to the persisted/stale-
            # cache fallback below, never crash the whole request into
            # main.py's generic 500 handler — that's exactly what turned a
            # stable, already-`valid` ticker like AAPL into "Valoración no
            # disponible" / "Error 404 (unknown)" for the user, despite
            # having a perfectly good persisted row the entire time.
            logger.exception("company_diagnostic(%s): get_fundamental_analysis raised", ticker)
            return None, None
        if not d:
            return None, None
        # Wrapped so an unexpected exception here (a real code bug hitting
        # some ticker-specific data shape, not one of build_company_
        # diagnostic's own deliberate None-return gates, which already log
        # their own reason) logs loudly with a traceback instead of
        # surfacing as an opaque, unlabeled 500 indistinguishable from
        # every other failure on this endpoint.
        try:
            diag = await asyncio.wait_for(_run_in_financial_pool(build_company_diagnostic, ticker, d, lang), timeout=_LIVE_BUILD_TIMEOUT_S)
        except _FinancialPoolSaturated:
            logger.warning("company_diagnostic(%s): financial live-build pool saturated — skipping build_company_diagnostic, falling back", ticker)
            return d, None
        except asyncio.TimeoutError:
            logger.warning("company_diagnostic(%s): build_company_diagnostic exceeded %ss hard cap — abandoning this attempt", ticker, _LIVE_BUILD_TIMEOUT_S)
            return d, None
        except Exception:
            logger.exception("company_diagnostic(%s): build_company_diagnostic raised", ticker)
            return d, None
        return d, diag

    async def _diagnostic_only_refresh() -> dict:
        """2026-11-24, Nuvos Radar P1 D.1 follow-up (Diego: "no quiero
        desplegar ese comportamiento"). Reached only when `persisted`
        already carries a presentable valuation (valid/under_review/
        insufficient_data) but its snapshot's SHAPE is stale (e.g. a
        pre-financialTrends row) — never when there's no valuation on
        file at all (that case falls through to the real _attempt_build
        + persist_from_fetched_data path below, unchanged).

        Still runs the normal live-rebuild pipeline (get_fundamental_
        analysis + build_company_diagnostic) to obtain a fresh value for
        _DIAGNOSTIC_ONLY_FIELDS — but its freshly computed valuation.*,
        score, pillarScores, badges, competitorComparison,
        sectorComparison, and every other DCF/GQV-derived field are
        DISCARDED, never shown and never persisted. The vigente
        `persisted` row (intrinsic_value_usd, assumptions, methodology,
        model_version, financial_report_period, validation_status) is the
        ONLY source of truth for all of that — this function must never
        call persist_valuation / set_current_company_valuation."""
        nonlocal persisted
        from app.services.company_valuation_service import (
            persist_diagnostic_snapshot_only, get_persisted_valuation as _get_pv_fresh,
        )

        old_snapshot = persisted.get("diagnostic_snapshot")
        if not _is_presentable_diagnostic_snapshot(old_snapshot):
            old_snapshot = None

        # 2026-11-24 recomputation-skip follow-up (Diego: "evitar repetir
        # innecesariamente el cálculo" once financialTrends is already
        # persisted and current). Before paying for a full _attempt_build
        # (get_fundamental_analysis + build_company_diagnostic — FMP,
        # Finnhub, Yahoo analyst estimates, the DCF/peer-enrichment
        # machinery), check whether `old_snapshot` already carries a
        # financialTrends stamped with the ticker's CURRENT latest reported
        # fiscal period (same real-world invalidation signal used
        # elsewhere in this file for the quick-analysis cache — never an
        # arbitrary TTL). If so, nothing about these trend arrays could
        # have changed since they were computed — v2's only gap vs v3 is
        # this one field (see _DIAGNOSTIC_SHAPE_VERSION's bump comment
        # above), so old_snapshot is already functionally complete and can
        # be served as-is, with zero reconstruction and zero new write.
        _existing_trends = (old_snapshot or {}).get("financialTrends")
        _current_period = None
        if old_snapshot and _existing_trends and _existing_trends.get("_earningsPeriodAsOf"):
            _current_period = await asyncio.to_thread(_latest_reported_earnings_period, ticker)
            if _current_period and _current_period == _existing_trends.get("_earningsPeriodAsOf"):
                try:
                    quote = await asyncio.to_thread(fh_quote, ticker)
                except Exception:
                    quote = None
                result = _apply_live_quote_diagnostic(dict(old_snapshot), quote, lang)
                result["valuationAsOf"] = persisted.get("computed_at")
                result["validationStatus"] = persisted.get("validation_status")
                result["reviewReason"] = persisted.get("error_detail")
                return result

        async def _rebuild_and_merge(current_period_hint: str | None) -> dict | None:
            """The actual live rebuild + merge + self-correcting persist —
            unchanged from before this fix, just factored out so it can
            run either inline (no old_snapshot to fall back on) or in the
            background (old_snapshot exists, see below). Returns the
            merged result on success, or None if there's nothing to merge
            (fresh_diagnostic came back empty) or a concurrent republish
            was detected (logged, nothing more to do — the NEXT request
            will see that newer row via the normal persisted-read path)."""
            _, fresh_diagnostic = await _attempt_build()
            if not old_snapshot:
                return fresh_diagnostic  # caller handles the no-snapshot shape itself
            if not fresh_diagnostic:
                return None
            merged = dict(old_snapshot)
            for field in _DIAGNOSTIC_ONLY_FIELDS:
                if field in fresh_diagnostic:
                    merged[field] = fresh_diagnostic[field]
            period_hint = current_period_hint
            if "financialTrends" in merged and merged["financialTrends"]:
                if period_hint is None:
                    period_hint = await asyncio.to_thread(_latest_reported_earnings_period, ticker)
                merged["financialTrends"] = dict(merged["financialTrends"])
                merged["financialTrends"]["_earningsPeriodAsOf"] = period_hint
            row_id = persisted.get("id")
            if row_id:
                updated = await persist_diagnostic_snapshot_only(ticker, merged, _DIAGNOSTIC_SHAPE_VERSION, expected_row_id=row_id)
                if not updated:
                    logger.info(
                        "company_diagnostic(%s): diagnostic-only refresh lost a race to a concurrent valuation "
                        "republish — discarding this merge, a later request will see the newer row",
                        ticker,
                    )
                    return None
            return merged

        # 2026-11-25 (Fase 1.2 follow-up fix — Diego: freshness-ambiguous
        # case must stay synchronous): the Fix 3 background-refresh
        # shortcut below is only safe when either (a) there's no prior
        # `financialTrends` block to protect at all (pure v2-shape gap,
        # nothing the user could notice as "wrong"), or (b) the freshness
        # check above POSITIVELY CONFIRMED staleness — i.e. the live
        # `_latest_reported_earnings_period` lookup actually succeeded and
        # returned a period that genuinely differs from the stored stamp
        # (the only way `_current_period` is truthy at this point, since a
        # truthy match against a truthy stamp already returned above).
        # When a `financialTrends` block exists but freshness could NOT be
        # confirmed either way (no stamp to compare, or the live lookup
        # itself failed/returned None/""), treat it exactly as the
        # pre-Fix-3 code did (2026-11-24 edge-case tests, test_8/9/10 in
        # test_financial_trends_freshness_edge_cases.py): never silently
        # serve old data as if the ambiguity were resolved — do the real
        # synchronous rebuild and serve its result directly.
        _ambiguous_freshness = bool(old_snapshot and _existing_trends and not _current_period)

        if old_snapshot and _ambiguous_freshness:
            fresh_merged = await _rebuild_and_merge(_current_period)
            if fresh_merged:
                try:
                    quote = await asyncio.to_thread(fh_quote, ticker)
                except Exception:
                    quote = None
                result = _apply_live_quote_diagnostic(dict(fresh_merged), quote, lang)
                result["valuationAsOf"] = persisted.get("computed_at")
                result["validationStatus"] = persisted.get("validation_status")
                result["reviewReason"] = persisted.get("error_detail")
                return result
            # Rebuild came back empty or lost a concurrent-republish race —
            # fall back to serving old_snapshot, same degraded shape as the
            # generic stale path below (never worse than before this fix).
            try:
                quote = await asyncio.to_thread(fh_quote, ticker)
            except Exception:
                quote = None
            result = _apply_live_quote_diagnostic(dict(old_snapshot), quote, lang)
            result["valuationAsOf"] = persisted.get("computed_at")
            result["validationStatus"] = persisted.get("validation_status")
            result["reviewReason"] = persisted.get("error_detail")
            result["stale"] = True
            result["staleAsOf"] = (old_snapshot.get("financialTrends") or {}).get("_earningsPeriodAsOf")
            return result

        if old_snapshot:
            # 2026-11-25 (Fase 1, activación de las 53 empresas): previously
            # this always awaited the full live rebuild (get_fundamental_
            # analysis + build_company_diagnostic, up to _LIVE_BUILD_TIMEOUT_S
            # ≈ 8s) before returning ANYTHING — even though old_snapshot is
            # itself a real, presentable, merely schema-stale answer. Found
            # live: 50 of the 53 launch-candidate tickers are schema v2, so
            # their first post-launch open would each pay this ~8s wait for
            # no visible benefit (the diagnostic-only fields it fetches —
            # financialTrends, competitor/sector comparison — are a nice-to-
            # have refresh, not something the user is missing today).
            # old_snapshot is now served immediately; the rebuild+merge+
            # persist above runs in the background instead — the NEXT visit
            # (served by the fast _usable_snapshot path once the background
            # task's persist lands) picks up the refreshed fields, same end
            # result as before, just off the interactive request's budget.
            # This mirrors the exact shape of the 2026-11-10 company-
            # diagnostic earnings-freshness fix and the quick-analysis one
            # above — move a real but non-urgent recompute off the request
            # that's currently blocking on it.
            #
            # 2026-11-25 race-condition fix (test_H): `persisted` above was
            # read once, before this branch decided to trust it as "the"
            # answer. If a real republish (e.g. a human correction) lands in
            # the gap between that read and now, blindly serving the OLD
            # row here would show stale numbers for the rest of this
            # request's response AND let the background refresh below
            # persist a merge built on top of that stale row. Re-reading
            # get_persisted_valuation here is cheap — it's the same
            # Redis/Supabase-backed read as the original one, never a live
            # FMP/Finnhub rebuild — so it doesn't reintroduce the ~18s
            # problem this fix exists to avoid; it only changes behavior
            # when a different row id is actually found — i.e. when a
            # concurrent republish has already landed. Checked by row
            # identity, exactly like the existing persist_diagnostic_
            # snapshot_only(expected_row_id=...) guard above, not a
            # timestamp comparison, per
            # Diego: "no utilices únicamente timestamps para garantizar
            # identidad".
            _recheck = await get_persisted_valuation(ticker)
            if _recheck and _recheck.get("id") != persisted.get("id"):
                logger.info(
                    "company_diagnostic(%s): a newer valuation (id=%s) was published while this request was in flight — serving it instead of the snapshot captured at id=%s",
                    ticker, _recheck.get("id"), persisted.get("id"),
                )
                persisted = _recheck
                old_snapshot = persisted.get("diagnostic_snapshot")
                if not _is_presentable_diagnostic_snapshot(old_snapshot):
                    return await _degraded_diagnostic(ticker, lang, persisted)
                if persisted.get("snapshot_schema_version") == _DIAGNOSTIC_SHAPE_VERSION:
                    # The republish already carries the current shape —
                    # exactly the fast _usable_snapshot path at the top of
                    # this function would have taken had this newer row
                    # been the one read there. No background refresh
                    # needed: this row is already complete.
                    return await _degraded_diagnostic(ticker, lang, persisted)
                # Still schema-stale even after the re-read (rare: the
                # republish itself predates the shape bump) — fall through
                # to the exact same background-refresh handling below,
                # just anchored on the fresher row instead of the stale one.

            background_period_hint = _current_period

            async def _background_refresh() -> None:
                try:
                    await _rebuild_and_merge(background_period_hint)
                except Exception:
                    logger.exception("company_diagnostic(%s): background diagnostic-only refresh failed — old_snapshot already served, next visit will retry", ticker)

            asyncio.create_task(_background_refresh())
            try:
                quote = await asyncio.to_thread(fh_quote, ticker)
            except Exception:
                quote = None
            result = _apply_live_quote_diagnostic(dict(old_snapshot), quote, lang)
            result["valuationAsOf"] = persisted.get("computed_at")
            result["validationStatus"] = persisted.get("validation_status")
            result["reviewReason"] = persisted.get("error_detail")
            result["stale"] = True
            result["staleAsOf"] = (old_snapshot.get("financialTrends") or {}).get("_earningsPeriodAsOf")
            return result

        # No rich snapshot to protect/merge onto (a numeric-only or
        # pre-migration-117 row) — the existing cut-down reconstruction
        # already sources its valuation purely from `persisted`'s numeric
        # columns, never from a live DCF run, so it's already safe as-is.
        # Deliberately NOT persisted here (a cut-down shape stamped with
        # the current _DIAGNOSTIC_SHAPE_VERSION would wrongly make a
        # future visit's _usable_snapshot check treat it as a complete
        # rendered ficha and skip ever building a real one).
        #
        # 2026-12-08 Fase 2 (Grupo B latency fix): `insufficient_data` is
        # ALREADY the authoritative, persisted answer — there is nothing a
        # same-request live rebuild can tell us about whether a valuation
        # exists that `_degraded_diagnostic` doesn't already know from
        # `persisted` itself. Blocking this request on a full
        # `_LIVE_BUILD_TIMEOUT_S`-capped rebuild just to re-derive the same
        # "no, still not computable" answer is pure wasted latency —
        # confirmed live as the exact cause of LRCX/BA/DOW/MRNA/ROK/SPG/
        # OTIS's 3-8s opens. Respond immediately with the honest degraded
        # state, and let the ONE thing a live call could still usefully
        # refresh (`financialTrends`, via the project's own existing
        # diagnostic-only background-write path — never score/valuation/
        # validation_status) happen off the request, rate-limited per
        # ticker by the lock below. `validation_status` itself is owned
        # entirely by the separate valuation engine/backfill (never
        # touched here or by persist_financial_trends_only) — when THAT
        # pipeline later marks this ticker `valid`/`under_review` with a
        # real snapshot, the very next request's `_usable_snapshot` check
        # at the top of `_company_diagnostic_result` picks it up
        # immediately; nothing here needs to "promote" it.
        #
        # `valid`/`under_review` tickers reaching this same branch (a real
        # but numeric-only/pre-117 row) are UNCHANGED — they still run the
        # inline rebuild exactly as before this fix, since for them a live
        # attempt can genuinely add a richer financialTrends block the
        # user would otherwise wait another visit for, and they are not
        # the latency problem this fix targets.
        if persisted.get("validation_status") == "insufficient_data":
            lock_key = f"insufficient_data_bg_trends_refresh:{ticker}"
            token = acquire_lock(lock_key, ttl=_INSUFFICIENT_DATA_BG_REFRESH_COOLDOWN_S)
            if token is not None:
                async def _bg_trends_refresh():
                    from app.services.company_valuation_service import persist_financial_trends_only
                    try:
                        outcome = await persist_financial_trends_only(ticker)
                        logger.info("company_diagnostic(%s): background financialTrends refresh for insufficient_data ticker: %s", ticker, outcome)
                    except Exception:
                        logger.exception("company_diagnostic(%s): background financialTrends refresh failed", ticker)
                    # Deliberately NOT released here — the lock's own TTL
                    # (_INSUFFICIENT_DATA_BG_REFRESH_COOLDOWN_S) is the
                    # cooldown, so a popular ticker can't re-trigger this
                    # on every visit once the refresh completes.
                task = asyncio.create_task(_bg_trends_refresh())
                _BACKGROUND_SCAN_TASKS.add(task)
                task.add_done_callback(_BACKGROUND_SCAN_TASKS.discard)

            # 2026-12-09 Fase 2, Opción A (Diego: "sin recalcular, modificar
            # ni mostrar valoraciones no confirmadas") — separate, narrower
            # mechanism, restricted to exactly 5 explicitly-authorized
            # tickers (SELECTIVE_RECOVERY_TICKERS), never the rest of the
            # insufficient_data universe. Checks `next_retry_at` BEFORE
            # acquiring any lock or spending any resource, per Diego's
            # explicit ordering — a ticker still inside its own backoff
            # window gets neither this nor the financialTrends refresh
            # above delayed or sped up; this is purely additive.
            from app.services.company_valuation_service import SELECTIVE_RECOVERY_TICKERS
            if ticker in SELECTIVE_RECOVERY_TICKERS:
                _next_retry_raw = persisted.get("next_retry_at")
                _retry_due = True
                if _next_retry_raw:
                    try:
                        _retry_due = datetime.fromisoformat(_next_retry_raw.replace("Z", "+00:00")) <= datetime.now(timezone.utc)
                    except Exception:
                        _retry_due = True  # unparseable stamp — don't let a formatting issue freeze recovery forever
                if _retry_due:
                    _sel_lock_key = f"selective_recovery_snapshot_refresh:{ticker}"
                    _sel_token = acquire_lock(_sel_lock_key, ttl=_SELECTIVE_RECOVERY_COOLDOWN_S)
                    if _sel_token is not None:
                        async def _bg_selective_recovery():
                            from app.services.company_valuation_service import rebuild_diagnostic_snapshot_fields_only
                            try:
                                outcome = await rebuild_diagnostic_snapshot_fields_only(ticker, lang)
                                logger.info("company_diagnostic(%s): selective recovery background refresh: %s", ticker, outcome)
                            except Exception:
                                logger.exception("company_diagnostic(%s): selective recovery background refresh failed", ticker)
                            # Deliberately NOT released early — same cooldown-
                            # via-TTL pattern as the financialTrends lock above.
                        _sel_task = asyncio.create_task(_bg_selective_recovery())
                        _BACKGROUND_SCAN_TASKS.add(_sel_task)
                        _sel_task.add_done_callback(_BACKGROUND_SCAN_TASKS.discard)

            return await _degraded_diagnostic(ticker, lang, persisted)

        # Nothing to fall back on while a rebuild runs, so this case still
        # blocks on it inline — unchanged from before this fix.
        fresh_diagnostic = await _rebuild_and_merge(_current_period)
        result = await _degraded_diagnostic(ticker, lang, persisted)
        if fresh_diagnostic:
            for field in _DIAGNOSTIC_ONLY_FIELDS:
                if field in fresh_diagnostic:
                    result[field] = fresh_diagnostic[field]
        return result

    if persisted and persisted.get("validation_status") in ("valid", "under_review", "insufficient_data"):
        logger.info(
            "company_diagnostic(%s): shape v%s stale but a presentable valuation (status=%s) is already on file — "
            "diagnostic-only refresh, valuation stays untouched",
            ticker, _DIAGNOSTIC_SHAPE_VERSION, persisted.get("validation_status"),
        )
        return await _diagnostic_only_refresh()

    data, diagnostic = await _attempt_build()
    if not diagnostic:
        # `ticker` already resolved to a real company above — for an
        # established ticker, a failure here is far more likely a
        # transient upstream hiccup (FMP/Finnhub rate limit or timeout,
        # e.g. the FMP 300 calls/min Starter-plan cap getting exceeded
        # under load, confirmed live 2026-09-07) than a genuine "not
        # enough data" verdict. Diego: "esta pantalla NUNCA debe fallar,
        # SIEMPRE debe abrir."
        logger.warning("company_diagnostic(%s): first attempt failed (had_data=%s)", ticker, bool(data))
        # A stale-but-full diagnostic (this cache's own 90-day ceiling,
        # see _COMPANY_DIAGNOSTIC_CACHE_TTL — only skipped above because a
        # NEW earnings period was reported since, not because it's wrong)
        # has real narrative/scores, strictly more complete than the
        # persisted-valuation fallback below — serve it directly instead
        # of burning a second live attempt first.
        if cached:
            logger.warning("company_diagnostic(%s): serving stale cache instead of retrying (earnings period changed)", ticker)
            stale = dict(cached)
            stale["stale"] = True
            stale["staleAsOf"] = stale.get("_earnings_period")
            # Price/quote come from Finnhub, an entirely separate provider
            # from the one that just failed (FMP/Fiscal.ai/yfinance) — worth
            # a fresh attempt even on the fallback path, never fabricated,
            # falls back to the cached price unchanged if this also fails.
            try:
                fresh_quote = await asyncio.to_thread(fh_quote, ticker)
            except Exception:
                fresh_quote = None
            return _apply_live_quote_diagnostic(stale, fresh_quote, lang)
        # Diego, 2026-10-21: a valid, CURRENT persisted valuation already
        # in hand (checked above, before the first attempt) means there's
        # no need to wait out a second live attempt + its 2.5s backoff
        # before showing the user something real — go straight to the
        # valuation_only state. Confirmed live this is what let AMZN's
        # request latency exceed what a client/proxy would wait for,
        # hiding a perfectly good persisted valuation behind a timeout.
        if has_persisted_fallback:
            logger.warning("company_diagnostic(%s): persisted row available (status=%s) — skipping retry, serving degraded", ticker, persisted.get("validation_status"))
            return await _degraded_diagnostic(ticker, lang, persisted)
        # 2026-11-11 P0 (CHTR/guest "unavailable" incident): the ONE
        # persisted read at the top of this function is unguarded against a
        # transient Supabase connection hiccup under concurrent load
        # (documented in get_persisted_valuation's own docstring — confirmed
        # live 2026-10-28 for NVDA/AAPL, a fast <1s generic failure). If THAT
        # single read happened to land inside such a window, `persisted` is
        # wrongly None for the rest of this request even though the row (and
        # its full snapshot) is genuinely there the whole time. Reproduced
        # live for CHTR during a 50-ticker backfill batch's heavy concurrent
        # Supabase writes: the guest endpoint burned ~18.5s on two failed
        # live-rebuild attempts (Yahoo rate-limited) and then showed
        # "unavailable" for a ticker with a perfectly good persisted
        # under_review snapshot the entire time. A cheap second lookup here
        # — before paying for a second live attempt — recovers this case for
        # free in the common case (the original contention has almost
        # always cleared a few seconds later) and costs nothing extra when
        # it hasn't (same fast-failing, already-guarded read).
        persisted = await get_persisted_valuation(ticker)
        has_persisted_fallback = bool(persisted)
        if has_persisted_fallback:
            logger.warning("company_diagnostic(%s): persisted row recovered on re-check (status=%s) — serving degraded instead of a second costly live attempt", ticker, persisted.get("validation_status"))
            return await _degraded_diagnostic(ticker, lang, persisted)
        logger.warning("company_diagnostic(%s): no stale cache or persisted valuation — retrying once", ticker)
        await asyncio.sleep(2.5)
        data, diagnostic = await _attempt_build()
    if not data or not diagnostic:
        # Reached only when: the first attempt failed, the persisted
        # re-check above also came up empty, there was no stale cache, and
        # the retry also failed — confirmed live: when EVERY financial-data
        # provider (FMP + Fiscal.ai + yfinance) is simultaneously
        # rate-limited/down, both attempts can fail even for a completely
        # normal, liquid ticker. One more persisted re-check here is cheap
        # insurance against the same transient-Supabase-hiccup window
        # (see above) having outlasted the first re-check — by now a full
        # live-build cycle's worth of time has passed, so the odds of it
        # still being down are low, and the cost of asking again is a
        # single already-guarded, already-cached-fast-path read.
        persisted = await get_persisted_valuation(ticker)
        if persisted:
            logger.warning("company_diagnostic(%s): persisted row recovered on final re-check (status=%s) — serving degraded instead of 'unavailable'", ticker, persisted.get("validation_status"))
            return await _degraded_diagnostic(ticker, lang, persisted)
        logger.warning(
            "company_diagnostic(%s): get_fundamental_analysis/build_company_diagnostic returned falsy on both "
            "attempts, and no stale cache or persisted valuation exists — showing 'unavailable'", ticker,
        )
        return await _degraded_diagnostic(ticker, lang, persisted)
    # (data and diagnostic are both guaranteed non-None past this point —
    # either the rebuild succeeded, or one of the fallbacks above already
    # returned, or the 404 above already raised.)

    narrative = None
    if use_ai:
        try:
            narrative = await generate_company_diagnostic_narrative(
                data=data, diagnostic=diagnostic, lang=lang, user_id=user_id,
            )
        except Exception as exc:
            logger.warning("company_diagnostic(%s): narrative generation failed: %s", ticker, exc)
    if narrative:
        diagnostic["oneLinerPitch"] = narrative.get("oneLinerPitch") or f"{diagnostic['companyName']} ({ticker}) — {diagnostic['scoreLabel']}."
        diagnostic["investmentThesis"] = narrative.get("investmentThesis")
        diagnostic["noiseVsReality"] = narrative.get("noiseVsReality")
        diagnostic["actionPlan"] = narrative.get("actionPlan")
    else:
        # oneLinerPitch is the one narrative-adjacent field the frontend
        # always renders (never treated as optional) — when the AI call
        # fails, fall back to a real, templated sentence built purely from
        # already-real fields (never a fabricated number/claim), same
        # discipline as badges/moatPoints. The other 3 fields stay None
        # (never a fabricated placeholder) — the frontend must treat those
        # as optional rather than show fake narrative.
        diagnostic["oneLinerPitch"] = f"{diagnostic['companyName']} ({ticker}) — {diagnostic['scoreLabel']}."
        diagnostic["investmentThesis"] = None
        diagnostic["noiseVsReality"] = None
        diagnostic["actionPlan"] = None

    diagnostic["_earnings_period"] = await asyncio.to_thread(_latest_reported_earnings_period, ticker)
    diagnostic["_schema_version"] = _DIAGNOSTIC_SHAPE_VERSION

    # 2026-11-24 P0 (Redis/Supabase divergence incident, AAPL) — REPLACES
    # the old fire-and-forget write-through entirely. This used to be
    # `cache_set` (committing the just-computed numbers to a 2-year TTL
    # key) immediately followed by `asyncio.create_task(persist_from_
    # fetched_data(...))` — never awaited, errors swallowed. That let a
    # valuation Redis already served to users outlive its own failed (or
    # simply never-attempted-for-this-status) Supabase confirmation
    # indefinitely; the AAPL incident's 4 stale keys are the live proof.
    # Diego: "la respuesta HTTP del request original tampoco debe exponer
    # una valoración no persistida" — so this is now AWAITED, and the
    # ORIGINAL request's own response is gated on its result, not just
    # future cache reads. `persist_from_fetched_data` reuses THIS
    # diagnostic's own `valuation` numbers (via scenarios_override) rather
    # than recomputing them a second time — see its docstring.
    from app.services.company_valuation_service import persist_from_fetched_data, get_persisted_valuation as _get_pv_confirm
    confirmed_row = await persist_from_fetched_data(
        ticker, data, diagnostic=diagnostic, snapshot_schema_version=_DIAGNOSTIC_SHAPE_VERSION,
    )
    if confirmed_row and confirmed_row.get("id"):
        # Persistence confirmed — this row IS now the vigente valuation,
        # so its own numbers (which should already be identical to
        # `diagnostic["valuation"]`'s, thanks to scenarios_override) become
        # authoritative, and this cache entry is marked with its real id.
        diagnostic = _apply_authoritative_valuation_diagnostic(diagnostic, confirmed_row, lang)
        # 2026-11-24 hardening pass, requirement 3 (distributed concurrency)
        # — REPLACES the previous manual "one more force_fresh re-check"
        # (which only narrowed a cross-process race window, never closed
        # it: nothing stopped an OS-scheduling delay between that check and
        # this cache_set from still letting an older result win). This is
        # now an atomic Redis compare-and-swap (`cache_set_if_newer`,
        # app/core/cache.py) keyed on the AUTHORITATIVE row's own
        # `computed_at` — not wall-clock, so it's comparable across
        # processes regardless of clock skew — so whichever worker's write
        # actually reaches Redis LAST with an OLDER version is the one that
        # loses, unconditionally, with no timing gap left to race through.
        # No lock, no blocking: each worker's write either lands or doesn't
        # in one round trip, and a crashed worker can never hold anything
        # open — there is nothing TO hold, only a single atomic Lua check.
        version = str(confirmed_row.get("computed_at") or "")
        wrote = cache_set_if_newer(cache_key, diagnostic, _COMPANY_DIAGNOSTIC_CACHE_TTL, version=version)
        if not wrote:
            # Someone else's publish already won in Redis — read it back so
            # THIS request's own HTTP response reflects the real vigente
            # value too, not its own now-superseded one (Redis correctness
            # alone isn't enough; the response must match it).
            really_current = await _get_pv_confirm(ticker, force_fresh=True)
            if really_current and really_current.get("id") and really_current["id"] != confirmed_row["id"]:
                logger.info("company_diagnostic(%s): a newer valuation (%s) won the race over this request's own (%s) — deferring to it", ticker, really_current["id"], confirmed_row["id"])
                diagnostic["_source_valuation_id"] = None  # force the overlay below to re-apply even if ids happened to collide
                diagnostic = _apply_authoritative_valuation_diagnostic(diagnostic, really_current, lang)
        return diagnostic

    # Persistence failed, or this build's result was never eligible to
    # become the new vigente row (e.g. under_review/insufficient_data —
    # persist_from_fetched_data's own, pre-existing "valid only" gate).
    # Either way, Supabase's CURRENT row — whatever it actually is right
    # now — is the only thing honest to show; the numbers just computed
    # are explicitly NOT cached and NOT returned, however complete/costly
    # the rest of this diagnostic (AI narrative included) turned out to
    # be. `force_fresh=True` for the same reason as the cache-hit
    # reconciliation above: this decision can't depend on a 1h-stale read.
    logger.warning("company_diagnostic(%s): live rebuild succeeded but its own persist did not confirm — falling back to the real vigente row instead of serving unconfirmed numbers", ticker)
    fallback_persisted = await _get_pv_confirm(ticker, force_fresh=True)
    return await _degraded_diagnostic(ticker, lang, fallback_persisted)


async def _radar_access_gate(query: str, user_id: str | None) -> tuple[str | None, dict | None]:
    """Nuvos Radar Freemium gate (Fase 2, Diego 2026-12-29) — resolves
    `query` to a real ticker and checks access BEFORE either caller below
    builds/returns any real diagnostic data. Returns (ticker, None) when
    access is granted (caller proceeds normally), or (ticker, teaser)
    when locked — the caller must return `teaser` as-is and skip
    `_company_diagnostic_result` entirely, never computing it first.

    Deliberately NOT inside `_company_diagnostic_result` itself: that
    function is also called by `radar_export_service.py` for report
    generation, which is not a live Freemium-gated user request and must
    keep working unchanged.

    When `query` doesn't resolve to a real ticker at all, returns
    (None, None) so the caller's own existing 404 (`_company_diagnostic_
    result`'s "No se pudo identificar esa empresa/ticker") fires exactly
    as before — this gate only ever adds a NEW failure mode (locked), it
    never changes the existing "ticker not found" one."""
    ticker = await asyncio.to_thread(_resolve_quick_ticker, query)
    if not ticker:
        return None, None
    from app.services.company_valuation_service import normalize_ticker_symbol
    ticker = normalize_ticker_symbol(ticker)
    from app.services.radar_access_service import check_radar_access, locked_teaser
    access = await check_radar_access(ticker, user_id)
    if access.unlocked:
        return ticker, None
    return ticker, locked_teaser(ticker, access)


@router.get("/company-diagnostic")
@limiter.limit("30/minute")
async def company_diagnostic(request: Request, query: str, lang: str | None = None, user_id: str = Depends(get_current_user_id)):
    """CompanyDiagnosticCard's real-data backing (see /Users/diegoarria/
    .claude/plans/cosmic-munching-crown.md) — real deterministic scores/
    badges/moat-points/competitor-comparison from `company_diagnostic_
    service.py`, plus (Premium only, see below) ONE on-demand AI call
    (`ai_service.generate_company_diagnostic_narrative`) for the thesis/
    noise-vs-reality/action-plan narrative fields.

    Free/guest users get the identical real deterministic diagnostic
    Premium sees, for their first _FREE_VI_SEARCH_LIMIT searches each week
    (Diego, 2026-08-19: "vamos a asustar a todos los usuarios si no
    mostramos valor" — a flat Premium-only 403 showed nothing but an
    upsell card even on searches well within the free weekly allowance) —
    but never the AI narrative (Diego, 2026-09-07: "cero tokens de gasto
    para los usuarios gratis, para los premium mantenlo personalizado"):
    oneLinerPitch is a templated sentence built from real fields, and
    investmentThesis/noiseVsReality/actionPlan stay None, same shape as
    the pre-existing Claude-failure fallback. This endpoint is called in
    parallel with /quick-analysis for the same search action; quick_
    analysis is the one that actually increments the weekly counter, so
    this only performs a READ-ONLY check (_vi_search_limit_already_
    exceeded) to avoid double-charging the same search.

    Cached per (ticker, lang, tier) for up to 90 days, same earnings-period
    freshness re-check as /quick-analysis and /nif-dashboard — this is a
    genuinely on-demand endpoint, never called from the weekly full-universe
    screener refresh (see company_diagnostic_service.py's own docstring for
    the cost reasoning)."""
    # Nuvos Radar Freemium gate (Fase 2, Diego 2026-12-29) — runs BEFORE
    # any profile fetch or diagnostic build. Uses its own fresh premium
    # check (fetch_fresh_subscription_fields), independent of the
    # possibly-cached `profile` fetched below for the pre-existing
    # vi_search_count logic, and fails closed on any error — never
    # grants access by default. This is additive: it does not alter
    # `_vi_search_limit_already_exceeded`/the vi_search counter at all,
    # it only short-circuits BEFORE that existing logic for a ticker this
    # gate itself locks.
    radar_ticker, radar_locked_response = await _radar_access_gate(query, user_id)
    if radar_locked_response is not None:
        return radar_locked_response

    from app.api.routes.chat import _is_premium
    profile = await _get_user_profile_safe(user_id)
    if profile is None:
        raise HTTPException(status_code=404, detail="Profile not found. Complete onboarding first.")
    is_premium = _is_premium(profile)
    # Diego, 2026-09-09: past the weekly free search limit, this used to
    # hard-403 with nothing but an upsell card. The real deterministic
    # diagnostic already costs zero AI tokens for free/guest either way
    # (use_ai=is_premium below, independent of this counter) — so it still
    # computes and returns the real thing now, flagged `locked: true`; the
    # frontend blurs everything but name/logo/price instead of showing an
    # empty page.
    locked = not is_premium and _vi_search_limit_already_exceeded(profile)

    if lang not in ("es", "en"):
        lang = getattr(profile, "preferred_language", None) or "es"

    diagnostic = await _company_diagnostic_result(query, lang, user_id, use_ai=is_premium)
    if locked:
        diagnostic = {**diagnostic, "locked": True}
    return diagnostic


@router.get("/company-diagnostic/public")
@limiter.limit("20/minute")
async def company_diagnostic_public(request: Request, query: str, guest_id: str = Query(..., min_length=1), lang: str | None = None):
    """Guest (no account) equivalent of company_diagnostic — same real data,
    same cache, gated by the same read-only weekly-allowance check keyed by
    an anonymous client-generated guest_id (see _guest_vi_search_limit_
    already_exceeded / quick_analysis_public for the identical pattern).

    Nuvos Radar Freemium gate (Fase 2, Diego 2026-12-29): a guest has no
    stable, device-independent identity, so they get NO weekly allowance
    beyond the 3 permanently-exempt tickers (AAPL/AMZN/MSFT) — any other
    ticker returns the locked teaser immediately, before this function's
    own pre-existing guest_id-based counter is ever consulted."""
    radar_ticker, radar_locked_response = await _radar_access_gate(query, None)
    if radar_locked_response is not None:
        return radar_locked_response

    locked = _guest_vi_search_limit_already_exceeded(guest_id)
    if lang not in ("es", "en"):
        lang = "es"
    # Guests are never Premium — always the zero-token templated tier.
    diagnostic = await _company_diagnostic_result(query, lang, None, use_ai=False)
    if locked:
        diagnostic = {**diagnostic, "locked": True}
    return diagnostic


def _log_thesis_event(user_id: str, ticker: str, result: dict) -> None:
    """Investment Graph — every time a user views this ticker's valuation
    (whether freshly computed or served from cache), it's logged as a
    'thesis' node in that company's history. Logged on BOTH exit paths of
    quick_analysis (cache hit and fresh compute) since viewing the analysis
    is the event that matters here, not whether the numbers were recomputed."""
    from app.services import investment_graph_service as graph_service
    asyncio.create_task(graph_service.log_event(
        user_id, ticker, "thesis",
        payload={
            "company_name": result.get("company_name"),
            "price": result.get("price"),
            "margin_of_safety_pct": result.get("margin_of_safety_pct"),
            "composite_score": result.get("composite_score"),
            "confidence_meter": result.get("confidence_meter"),
        },
    ))


_WEEKLY_HISTORY_TTL = 24 * 86400  # ~3 weeks — rolling "don't repeat" window
_WEEKLY_HISTORY_MAX = 15          # last 3 weeks' worth of picks (5/week)


def _weekly_cache_key(user_id: str) -> str:
    # isocalendar() weeks run Mon-Sun, but the Screener Semanal cadence is
    # Sunday-to-Saturday (generated + pushed Sunday morning, see worker.py's
    # job_weekly_screener_generate) — shift the date forward one day so
    # Sunday itself already lands in the upcoming week's bucket instead of
    # the ending one, or Sunday's pre-generated cache would be written under
    # a key that goes stale the moment Monday's real ISO week begins.
    shifted = datetime.now() + timedelta(days=1)
    iso_year, iso_week, _ = shifted.isocalendar()
    return f"screener:weekly:{user_id}:{iso_year}:{iso_week}"


def _weekly_history_key(user_id: str) -> str:
    return f"screener:weekly:history:{user_id}"


async def _generate_weekly_picks_for_user(
    user_id: str, existing: list[str], stocks: list[dict], profile=None,
) -> dict:
    """Shared by the on-demand /weekly route and the Sunday pre-generation
    job (worker.py's job_weekly_screener_generate) — same personalization,
    same hard risk-tier guardrail, same repeat-avoidance history, whichever
    caller populates the week's cache first."""
    recent = cache_get(_weekly_history_key(user_id)) or []
    # Also skip tickers shown in recent weeks — falls back to the full pool
    # if that filter would leave nothing (never block a user down to zero).
    candidates_all = [s for s in stocks if s["ticker"] not in existing]
    candidates = [s for s in candidates_all if s["ticker"] not in recent] or candidates_all

    if profile is None:
        profile = await _get_user_profile_safe(user_id)
    result = await ai_service.generate_weekly_picks(candidates, profile, existing, recent_tickers=recent)
    result["generated_at"] = datetime.now().isoformat()

    new_tickers = [p["ticker"] for p in result.get("picks", []) if p.get("ticker")]
    if new_tickers:
        updated_history = (new_tickers + [t for t in recent if t not in new_tickers])[:_WEEKLY_HISTORY_MAX]
        cache_set(_weekly_history_key(user_id), updated_history, ttl=_WEEKLY_HISTORY_TTL)

    return result


@router.get("/weekly")
async def weekly_picks(
    tickers: str = "",
    user_id: str = Depends(get_current_user_id),
):
    """Return 5 personalized weekly picks based on user profile and existing
    portfolio — this is the Screener Semanal. Cache is pre-warmed for every
    Premium user every Sunday by worker.py's job_weekly_screener_generate;
    this on-demand path is the fallback for any user that job missed (new
    Premium user mid-week, a run that failed for them, etc.), so the cache
    is never left empty until next Sunday.

    Premium-only: the Sunday batch job already only generates for Premium
    users, but this on-demand fallback had no gate at all, so a Free user
    hitting this endpoint directly got the real AI-generated picks for
    free (and cost a real Claude call on top of it). Diego, 2026-08-30 —
    Free's web/mobile card now renders its own blurred preview and never
    calls this route; this is the actual enforcement, not just UI
    politeness.

    Diego, 2026-09-09: the Free preview used to be 3 hardcoded fake rows
    (ticker "TICK", price "$—.—"). Free now gets 3 REAL tickers instead —
    reusing pick_weekly_opportunities_for_user, the exact same zero-AI-cost
    real DCF-backed candidate picker the Sunday "5 Nuevas Oportunidades"
    push already uses — with no `why`/`catalyst`/`risk` narrative (that's
    the actual Premium AI content this route still never generates for
    Free). `already_sent` is deliberately empty here: this is a read-only
    display, never written to weekly_opportunities_history, so it can't
    interfere with that push's own never-repeat guarantee."""
    from app.api.routes.chat import _is_premium
    from app.services.undervalued_screener_service import pick_weekly_opportunities_for_user
    profile = await _get_user_profile_safe(user_id)
    if not _is_premium(profile):
        risk_tolerance = getattr(profile, "risk_tolerance", None) if profile else None
        teaser = pick_weekly_opportunities_for_user(risk_tolerance, already_sent=set(), count=3)
        teaser_picks = [
            {
                "ticker": c.get("ticker"), "sector": c.get("sector"), "price": c.get("price"),
                "change_pct": None, "why": None, "catalyst": None, "risk": None,
            }
            for c in teaser
        ]
        return {"locked": True, "week_theme": None, "business_profile": None, "picks": teaser_picks, "mentor_note": None, "disclaimer": None}

    existing  = [t.strip().upper() for t in tickers.split(",") if t.strip()]
    cache_key = _weekly_cache_key(user_id)
    cached    = cache_get(cache_key)
    if cached:
        return cached

    # Diego, 2026-09-23: "necesito que abra en máximo 10 segundos" — the
    # frontend now fires a short-timeout attempt first and, if that alone
    # can't make the budget, a second background attempt with more room.
    # Both hit this exact route for the same user on a real cache miss,
    # which without a lock meant two separate live generations (two full
    # Claude calls) running in parallel for one person's one weekly
    # request. Dedupe per user: whichever request gets here first does the
    # real work; any other concurrent request for the same user just waits
    # on it and reuses its result instead of paying for its own.
    lock = _weekly_picks_inflight.setdefault(user_id, asyncio.Lock())
    async with lock:
        cached = cache_get(cache_key)  # a concurrent request may have just finished while we waited
        if cached:
            return cached
        try:
            return await _build_and_cache_weekly_picks(user_id, existing, cache_key)
        finally:
            _weekly_picks_inflight.pop(user_id, None)


async def _build_and_cache_weekly_picks(user_id: str, existing: list[str], cache_key: str) -> dict:
    # Rare path (Sunday's job already pre-warms every Premium user's cache —
    # see job_weekly_screener_generate) — but it still needs to answer FAST
    # when it does happen, not stall the request on a full ~556-ticker scan.
    # A random 200-ticker sample of UNIVERSE (bounded-parallel via
    # _fetch_batch) gives generate_weekly_picks() a plenty-diverse candidate
    # pool for one user's 5 picks without the full scan's worst-case
    # latency; the Sunday job still uses the complete UNIVERSE for
    # everyone's regular weekly cache, so no user permanently sees a
    # smaller-than-intended universe.
    sample_size = min(200, len(UNIVERSE))
    universe_sample = random.sample(UNIVERSE, sample_size)
    stocks = await asyncio.to_thread(_fetch_batch, universe_sample)
    stocks.sort(key=lambda x: x.get("score", 0), reverse=True)

    result = await _generate_weekly_picks_for_user(user_id, existing, stocks)
    cache_set(cache_key, result, ttl=_WEEKLY_TTL)
    return result


@router.post("/alert-context")
async def alert_context(request: dict, user_id: str = Depends(get_current_user_id)):
    """Return AI context for a price alert (called when user taps an alert)."""
    ticker    = request.get("ticker", "").upper()
    change_pct = request.get("change_pct", 0)
    profile   = await _get_user_profile_safe(user_id)
    direction = "subió" if change_pct >= 0 else "cayó"
    event     = f"{ticker} {direction} {abs(change_pct):.1f}% hoy"
    insight   = await ai_service.generate_alert_context(ticker, change_pct, profile)
    return {"ticker": ticker, "change_pct": change_pct, "insight": insight}
