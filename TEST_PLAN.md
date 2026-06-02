# IG Downloader - Test Plan

## 1. Introduction
This document outlines the test strategy, test cases, and procedures for verifying the functionality of the IG Downloader Chrome extension.

## 2. Test Environment
- **Browser**: Google Chrome (latest stable version)
- **OS**: Windows 10/11, macOS (latest)
- **Test Accounts**: 
  - Public Instagram account
  - Private Instagram account (for private content testing)
  - Business account (if applicable)

## 3. Test Types

### 3.1 Functional Testing
- Verify extension installation and loading
- Test sidebar UI functionality
- Test photo detection and download functionality
- Test direct video and reconstructable stream download functionality
- Test error handling and edge cases

### 3.2 Compatibility Testing
- Test across different Chrome versions
- Test on different operating systems
- Test with different screen resolutions

### 3.3 Performance Testing
- Test extension load time
- Test photo detection speed
- Test memory usage

### 3.4 Security Testing
- Verify secure handling of user credentials
- Test for XSS and injection vulnerabilities
- Verify proper permission usage

## 4. Test Cases

### 4.1 Installation & Setup
| ID | Test Case | Steps | Expected Result | Status |
|----|-----------|-------|-----------------|--------|
| TC-1.1 | Extension Installation | 1. Load unpacked extension in Chrome<br>2. Enable in chrome://extensions | Extension appears in Chrome toolbar | |
| TC-1.2 | Permission Request | 1. Install extension<br>2. Check permissions | Only necessary permissions are requested | |

### 4.2 Basic Functionality
| ID | Test Case | Steps | Expected Result | Status |
|----|-----------|-------|-----------------|--------|
| TC-2.1 | Sidebar Toggle | 1. Navigate to Instagram<br>2. Click extension icon | Sidebar toggles visibility | |
| TC-2.2 | Media Detection - Single Photo | 1. Open a single photo post<br>2. Check sidebar | Photo is detected and displayed | |
| TC-2.3 | Media Detection - Video | 1. Open a video post<br>2. Check sidebar | Video appears when a direct MP4 or reconstructable manifest is detected | |
| TC-2.4 | Media Detection - Reel | 1. Open a reel<br>2. Check sidebar | Reel media appears when supported URLs or manifests are detected | |
| TC-2.5 | Media Detection - Carousel | 1. Open a carousel post | Supported photos and videos are detected without duplicate rows | |

### 4.3 Download Functionality
| ID | Test Case | Steps | Expected Result | Status |
|----|-----------|-------|-----------------|--------|
| TC-3.1 | Single Download | 1. Open post with photo<br>2. Click download button | Photo downloads successfully | |
| TC-3.2 | Direct Video Download | 1. Open a post with a direct MP4<br>2. Click download | Video downloads successfully | |
| TC-3.3 | Download Naming | 1. Download a file | File is named appropriately with timestamp | |
| TC-3.4 | Download Location | 1. Set custom download location<br>2. Download file | File saves to correct location | |
| TC-3.5 | Stream Reconstruction | 1. Open a blob-backed video with an unencrypted HLS or DASH manifest<br>2. Click Download video | Complete stream file downloads successfully | |

### 4.4 Edge Cases
| ID | Test Case | Steps | Expected Result | Status |
|----|-----------|-------|-----------------|--------|
| TC-4.1 | No Media Detected | 1. Open page with no supported media | Shows "No media detected" message | |
| TC-4.2 | Network Issues | 1. Disconnect internet<br>2. Try to detect media | Graceful error handling | |
| TC-4.3 | Private Account | 1. View private account (not followed) | Handles gracefully | |
| TC-4.4 | Rate Limiting | 1. Perform multiple rapid downloads | Handles rate limiting appropriately | |

## 5. Test Execution

### 5.1 Prerequisites
- Install Chrome browser (latest version)
- Install the extension in developer mode
- Have test Instagram accounts ready
- Clear browser cache before testing

### 5.2 Test Data
- Test posts with different media types
- Test accounts with different privacy settings
- Test with various network conditions

## 6. Reporting
- Log all test cases with pass/fail status
- Document any bugs found with steps to reproduce
- Include screenshots for visual verification
- Note any performance issues

## 7. Exit Criteria
- All critical test cases must pass
- No high-priority bugs should remain open
- Performance should be within acceptable limits
- All security concerns must be addressed

## 8. Maintenance
- Update test cases when new features are added
- Review and revise test plan after major updates
- Keep test data up to date with Instagram's changes
