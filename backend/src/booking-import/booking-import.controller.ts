import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Param,
  Post,
  UnsupportedMediaTypeException,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import {
  bookingImportInputSchema,
  bookingImportSchema,
  ERROR_CODE,
  MAX_BOOKING_IMPORT_FILES,
  MAX_DOCUMENT_SIZE_BYTES,
  type BookingImport,
  type BookingImportMimeType,
} from '@waypoint/shared';
import { createZodDto, ZodSerializerDto } from 'nestjs-zod';
import { CurrentUser } from '../auth/current-user.decorator';
import type { Principal } from '../auth/principal';
import { sniffImageMimeType } from '../common/image-sniff';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { MembershipGuard } from '../trips/membership.guard';
import { BookingImportService } from './booking-import.service';

class BookingImportInputDto extends createZodDto(bookingImportInputSchema) {}
class BookingImportDto extends createZodDto(bookingImportSchema) {}

/** What the bytes are, whatever the client called them. */
const typeOf = (bytes: Buffer): BookingImportMimeType | null =>
  bytes.subarray(0, 1024).includes('%PDF-') ? 'application/pdf' : sniffImageMimeType(bytes);

@ApiTags('bookings')
@ApiBearerAuth()
@Controller('trips/:tripId/booking-imports')
@UseGuards(MembershipGuard)
export class BookingImportController {
  constructor(private readonly imports: BookingImportService) {}

  /** A 200 and not a 201: it creates nothing. */
  @Post()
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @ApiOkResponse({ type: BookingImportDto })
  @ZodSerializerDto(BookingImportDto)
  @UseInterceptors(
    FilesInterceptor('file', MAX_BOOKING_IMPORT_FILES, {
      limits: { fileSize: MAX_DOCUMENT_SIZE_BYTES },
    }),
  )
  read(
    @CurrentUser() user: Principal,
    @Param('tripId') tripId: string,
    @Body(new ZodValidationPipe(bookingImportInputSchema)) { text }: BookingImportInputDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
  ): Promise<BookingImport> {
    if (files?.length) {
      const documents = files.map(({ buffer }) => {
        const mimeType = typeOf(buffer);
        if (!mimeType) {
          throw new UnsupportedMediaTypeException({
            error: { code: ERROR_CODE.UNSUPPORTED_MEDIA_TYPE, message: 'Not a PDF or a picture' },
          });
        }
        return () => ({ mimeType, base64: buffer.toString('base64') });
      });
      return this.imports.read(tripId, user.userId, documents);
    }
    if (text) return this.imports.read(tripId, user.userId, [() => ({ text })]);
    throw new BadRequestException({
      error: { code: ERROR_CODE.VALIDATION_ERROR, message: 'file or text is required' },
    });
  }
}
